import { AsyncLocalStorage } from "node:async_hooks";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));

import { prismaMock } from "@/test/mocks/prisma";
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers";
import {
  createRevenueReclassification,
  previewRevenueReclassification,
} from "./accounting-reclassification";

const SOCIETY_ID = "clh3x2z4k0000qh8g7z1y2v3t";
const OTHER_SOCIETY_ID = "clh3x2z4k0099qh8g7z1y2v3t";

function mockSocietyData() {
  prismaMock.fiscalYear.findMany.mockResolvedValue([
    {
      id: "fy-current",
      year: new Date().getFullYear(),
      startDate: new Date(new Date().getFullYear(), 0, 1),
      endDate: new Date(new Date().getFullYear(), 11, 31, 23, 59, 59),
      isClosed: false,
    },
  ] as never);
  prismaMock.journalEntry.findMany.mockResolvedValue([
    {
      id: "je-1",
      reference: "invoice:inv-1:validation",
      fiscalYearId: "fy-current",
      entryDate: new Date(),
      status: "VALIDEE",
      lines: [
        { label: "SARL Dupont", debit: 1300, credit: 0, account: { code: "411000" } },
        { label: "Loyer", debit: 0, credit: 1000, account: { code: "706100" } },
        { label: "Provision sur charges", debit: 0, credit: 300, account: { code: "706100" } },
      ],
    },
  ] as never);
  prismaMock.invoice.findMany.mockResolvedValue([
    {
      id: "inv-1",
      invoiceNumber: "F-001",
      issueDate: new Date("2026-11-15T10:00:00Z"),
      invoiceType: "APPEL_LOYER",
      totalTTC: 1300,
      lease: { leaseType: "COMMERCIAL_369", destination: "COMMERCE" },
      creditNoteFor: null,
      lines: [
        { label: "Loyer", totalHT: 1000, accountingAccountCode: null },
        { label: "Provision sur charges", totalHT: 300, accountingAccountCode: null },
      ],
    },
  ] as never);
  // Plan de la société : tous les comptes cibles existent sous leur code par défaut.
  prismaMock.accountingAccount.findFirst.mockImplementation(((args: {
    where: { code: { startsWith: string } };
  }) => {
    const prefix = args.where.code.startsWith;
    const codes: Record<string, string> = {
      "7061": "706100",
      "7062": "706200",
      "7063": "706300",
      "7064": "706400",
      "7081": "708100",
      "165": "165000",
    };
    const code = codes[prefix];
    return Promise.resolve(code ? { id: `acc-${code}`, code, label: `Compte ${code}` } : null);
  }) as never);
  prismaMock.accountingAccount.findUnique.mockResolvedValue({ id: "acc-706100" } as never);
}

describe("reclassement des produits — cloisonnement et rôles", () => {
  it("refuse l'appel non authentifié", async () => {
    mockUnauthenticated();
    const res = await previewRevenueReclassification(SOCIETY_ID);
    expect(res.success).toBe(false);
    expect(prismaMock.journalEntry.findMany).not.toHaveBeenCalled();
  });

  it("refuse une société dont l'utilisateur n'est pas membre", async () => {
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    prismaMock.userSociety.findUnique.mockResolvedValue(null);
    const preview = await previewRevenueReclassification(OTHER_SOCIETY_ID);
    const created = await createRevenueReclassification(OTHER_SOCIETY_ID);
    expect(preview.success).toBe(false);
    expect(created.success).toBe(false);
    expect(prismaMock.journalEntry.findMany).not.toHaveBeenCalled();
    expect(prismaMock.journalEntry.create).not.toHaveBeenCalled();
  });

  it("refuse un gestionnaire", async () => {
    mockAuthSession("GESTIONNAIRE", SOCIETY_ID);
    const res = await createRevenueReclassification(SOCIETY_ID);
    expect(res.success).toBe(false);
    expect(prismaMock.journalEntry.create).not.toHaveBeenCalled();
  });
});

describe("previewRevenueReclassification", () => {
  beforeEach(() => {
    mockAuthSession("COMPTABLE", SOCIETY_ID);
    mockSocietyData();
  });

  it("donne les montants par compte sans rien écrire, requêtes filtrées par société", async () => {
    const res = await previewRevenueReclassification(SOCIETY_ID);
    expect(res.success).toBe(true);
    expect(res.data?.alreadyDone).toBeNull();
    expect(res.data?.invoiceCount).toBe(1);
    expect(res.data?.targets.map((t) => [t.accountCode, t.amount])).toEqual([
      ["706200", 1000],
      ["708100", 300],
    ]);
    expect(prismaMock.journalEntry.create).not.toHaveBeenCalled();
    expect(prismaMock.accountingAccount.upsert).not.toHaveBeenCalled();
    for (const call of [
      ...prismaMock.journalEntry.findMany.mock.calls,
      ...prismaMock.invoice.findMany.mock.calls,
      ...prismaMock.fiscalYear.findMany.mock.calls,
    ]) {
      expect((call[0] as { where: { societyId: string } }).where.societyId).toBe(SOCIETY_ID);
    }
  });
});

describe("createRevenueReclassification", () => {
  beforeEach(() => {
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    mockSocietyData();
  });

  it("crée une seule écriture OD en brouillon, équilibrée, avec la référence unique", async () => {
    prismaMock.journalEntry.findFirst.mockResolvedValue(null);
    prismaMock.journalEntry.create.mockResolvedValue({ id: "od-1" } as never);

    const res = await createRevenueReclassification(SOCIETY_ID);
    expect(res.success).toBe(true);
    expect(res.data).toMatchObject({ created: true, entryId: "od-1", totalAmount: 1300 });
    expect(prismaMock.journalEntry.create).toHaveBeenCalledTimes(1);

    const data = (prismaMock.journalEntry.create.mock.calls[0][0] as {
      data: {
        societyId: string;
        journalType: string;
        status: string;
        reference: string;
        label: string;
        lines: { create: { accountId: string; debit: number; credit: number }[] };
      };
    }).data;
    expect(data.societyId).toBe(SOCIETY_ID);
    expect(data.journalType).toBe("OD");
    expect(data.status).toBe("BROUILLON");
    expect(data.reference).toBe(`reclassement-produits:2026-12-14:${SOCIETY_ID}`);
    expect(data.label).toBe(
      "Reclassement des produits par nature — factures antérieures au 14/12/2026"
    );
    const lines = data.lines.create;
    expect(lines.reduce((s, l) => s + l.debit, 0)).toBe(1300);
    expect(lines.reduce((s, l) => s + l.credit, 0)).toBe(1300);
    expect(lines.filter((l) => l.accountId === "acc-706100").every((l) => l.debit > 0)).toBe(true);
  });

  it("idempotent : une 2e exécution ne crée rien", async () => {
    prismaMock.journalEntry.findFirst.mockResolvedValue({ id: "od-1" } as never);
    const res = await createRevenueReclassification(SOCIETY_ID);
    expect(res.success).toBe(true);
    expect(res.data).toMatchObject({ created: false, entryId: "od-1" });
    expect(prismaMock.journalEntry.create).not.toHaveBeenCalled();
  });
});

describe("A140 — deux reclassements simultanés (audit Codex du 15/12/2026)", () => {
  beforeEach(() => {
    mockAuthSession("ADMIN_SOCIETE", SOCIETY_ID);
    mockSocietyData();
  });

  it("une seule écriture de 1 300 € est créée sous la référence, la seconde exécution ne crée rien", async () => {
    // Base simulée : verrou de ligne tenu jusqu'à la fin de la transaction,
    // chaque opération rend la main (les deux appels s'entrelacent).
    const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
    const als = new AsyncLocalStorage<{ release: Array<() => void> }>();
    const locks = new Map<string, Promise<void>>();
    const created: Array<{ id: string; reference: string }> = [];

    prismaMock.$transaction.mockImplementation(((fn: (tx: unknown) => Promise<unknown>) => {
      const store = { release: [] as Array<() => void> };
      return als.run(store, async () => {
        try {
          return await fn(prismaMock);
        } finally {
          store.release.forEach((release) => release());
        }
      });
    }) as never);
    prismaMock.$queryRaw.mockImplementation((async (...args: unknown[]) => {
      await tick();
      const sql = (args[0] as readonly string[]).join("?");
      if (!/FOR (NO KEY )?UPDATE/.test(sql)) return [];
      const key = String(args[1]);
      while (locks.has(key)) await locks.get(key);
      let release!: () => void;
      locks.set(key, new Promise<void>((resolve) => (release = resolve)));
      als.getStore()!.release.push(() => {
        locks.delete(key);
        release();
      });
      return [{ id: key }];
    }) as never);
    prismaMock.journalEntry.findFirst.mockImplementation((async (args: {
      where: { reference?: string };
    }) => {
      await tick();
      return created.find((entry) => entry.reference === args.where.reference) ?? null;
    }) as never);
    prismaMock.journalEntry.create.mockImplementation((async (args: {
      data: { reference: string };
    }) => {
      await tick();
      const entry = { id: `od-${created.length + 1}`, reference: args.data.reference };
      created.push(entry);
      return { id: entry.id };
    }) as never);

    const [first, second] = await Promise.all([
      createRevenueReclassification(SOCIETY_ID),
      createRevenueReclassification(SOCIETY_ID),
    ]);

    expect(created).toHaveLength(1);
    expect([first.data?.created, second.data?.created].sort()).toEqual([false, true]);
    expect([first.data?.entryId, second.data?.entryId]).toEqual(["od-1", "od-1"]);
  });
});
