// @vitest-environment node
/**
 * Import des relevés locataires (audit Codex du 16/12/2026, A200 à A204) —
 * scénarios chiffrés rejoués contre les actions serveur, avec une base simulée
 * en mémoire pour les reprises de solde.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import { mockAuthSession } from "@/test/helpers";
import { createAuditLog } from "@/lib/audit";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/email", () => ({ sendPortalActivationEmail: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/env", () => ({ env: { APP_URL: "https://app.test", AUTH_URL: "https://app.test" } }));
vi.mock("@/lib/active-society", () => ({
  getOptionalAccessibleActiveSocietyId: vi.fn().mockResolvedValue("society-1"),
}));

import {
  importTenantLedgerStatement,
  previewTenantLedgerImport,
  cancelTenantLedgerImport,
} from "./tenant-mutations";
import { getTenantAccountStatement } from "./tenant-queries";
import { computeTenantBalances } from "@/lib/tenant-balances";
import { buildStatementMovements, summarizeStatement } from "@/lib/tenant-statement-movements";

const SOCIETY_ID = "society-1";
const TENANT_ID = "clh3x2z4k0002qh8g7z1y2v3t";

type Row = {
  id: string;
  societyId: string;
  tenantId: string;
  leaseId: string | null;
  label: string;
  amount: number;
  dueDate: Date;
  notes: string | null;
  reference: string | null;
  periodLabel: string | null;
  periodStart: Date | null;
  periodEnd: Date | null;
  balanceAfter: number | null;
  source: string;
  importBatchId: string | null;
  isReconciled: boolean;
  reconciledAt: Date | null;
  reconciledBankTransactionId: string | null;
  createdAt: Date;
};

let store: Row[] = [];

function matches(row: Row, where: Record<string, unknown> = {}): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (value === undefined) return true;
    const current = (row as unknown as Record<string, unknown>)[key];
    if (value && typeof value === "object" && !(value instanceof Date)) {
      const cond = value as { in?: unknown[]; not?: unknown };
      if (cond.in) return cond.in.includes(current);
      if ("not" in cond) return current !== cond.not;
    }
    return current === value;
  });
}

beforeEach(() => {
  store = [];
  mockAuthSession("COMPTABLE", SOCIETY_ID);
  prismaMock.tenant.findFirst.mockResolvedValue({ id: TENANT_ID } as never);
  prismaMock.lease.findFirst.mockResolvedValue(null);
  prismaMock.$executeRaw.mockResolvedValue(1 as never);
  prismaMock.tenantBalanceAdjustment.findFirst.mockImplementation((async (args: { where?: Record<string, unknown> }) =>
    store.find((r) => matches(r, args?.where)) ?? null) as never);
  prismaMock.tenantBalanceAdjustment.findMany.mockImplementation((async (args: { where?: Record<string, unknown> }) =>
    store.filter((r) => matches(r, args?.where))) as never);
  prismaMock.tenantBalanceAdjustment.createMany.mockImplementation((async (args: { data: Partial<Row>[] }) => {
    for (const data of args.data) {
      store.push({
        id: `adj-${store.length + 1}`,
        notes: null, reference: null, periodLabel: null, periodStart: null, periodEnd: null,
        balanceAfter: null, leaseId: null, importBatchId: null, source: "MANUAL",
        isReconciled: false, reconciledAt: null, reconciledBankTransactionId: null,
        createdAt: new Date("2026-12-16T10:00:00Z"),
        ...data,
      } as Row);
    }
    return { count: args.data.length };
  }) as never);
  prismaMock.tenantBalanceAdjustment.deleteMany.mockImplementation((async (args: { where?: Record<string, unknown> }) => {
    const before = store.length;
    store = store.filter((r) => !matches(r, args?.where));
    return { count: before - store.length };
  }) as never);
  prismaMock.invoice.findMany.mockResolvedValue([] as never);
  prismaMock.bankReconciliation.findMany.mockResolvedValue([] as never);
  prismaMock.bankTransaction.findMany.mockResolvedValue([] as never);
});

const RELEVE = [
  { date: "2026-01-01", label: "Loyer janvier", debit: 1000, credit: 0, balanceAfter: 1000, reference: "FAC-001" },
];

function totalStored(): number {
  return Math.round(store.reduce((s, r) => s + r.amount, 0) * 100) / 100;
}

describe("A200 — un même relevé importé deux fois", () => {
  it("le second import du même fichier est refusé : le solde reste à 1 000 € (et non 2 000 €)", async () => {
    const first = await importTenantLedgerStatement(SOCIETY_ID, { tenantId: TENANT_ID, lines: RELEVE });
    expect(first.success).toBe(true);
    expect(totalStored()).toBe(1000);

    const second = await importTenantLedgerStatement(SOCIETY_ID, { tenantId: TENANT_ID, lines: RELEVE });
    expect(second.success).toBe(false);
    expect(second.error).toContain("déjà été importé");
    expect(totalStored()).toBe(1000);
  });

  it("l'aperçu signale le lot existant (lien) et les mouvements en double avant validation", async () => {
    await importTenantLedgerStatement(SOCIETY_ID, { tenantId: TENANT_ID, lines: RELEVE });
    const preview = await previewTenantLedgerImport(SOCIETY_ID, { tenantId: TENANT_ID, lines: RELEVE });
    expect(preview.success).toBe(true);
    expect(preview.data?.existingBatch?.batchId).toBe(first(store).importBatchId);

    // Même mouvement dans un AUTRE fichier (libellé à la casse et aux accents près) : doublon signalé.
    const other = [
      { date: "2026-01-01", label: "LOYER  Janvier", debit: "1 000,00", credit: "" },
      { date: "2026-01-05", label: "Virement", debit: "", credit: "400" },
    ];
    const preview2 = await previewTenantLedgerImport(SOCIETY_ID, { tenantId: TENANT_ID, lines: other });
    expect(preview2.data?.existingBatch).toBeNull();
    expect(preview2.data?.duplicates).toEqual([expect.objectContaining({ line: 1, source: "COMPTE" })]);

    // Import refusé tant que les doublons ne sont pas confirmés.
    const refused = await importTenantLedgerStatement(SOCIETY_ID, { tenantId: TENANT_ID, lines: other });
    expect(refused.success).toBe(false);
    expect(refused.error).toContain("double");
    expect(totalStored()).toBe(1000);

    const accepted = await importTenantLedgerStatement(SOCIETY_ID, { tenantId: TENANT_ID, lines: other, acceptDuplicates: true });
    expect(accepted.success).toBe(true);
    expect(totalStored()).toBe(1600);
  });

  it("annule un lot entier, journalise, et permet de réimporter le fichier", async () => {
    const res = await importTenantLedgerStatement(SOCIETY_ID, { tenantId: TENANT_ID, lines: RELEVE });
    const batchId = res.data!.batchId;
    const cancel = await cancelTenantLedgerImport(SOCIETY_ID, { tenantId: TENANT_ID, batchId });
    expect(cancel.success).toBe(true);
    expect(cancel.data?.deleted).toBe(1);
    expect(store).toHaveLength(0);
    expect(createAuditLog).toHaveBeenCalledWith(expect.objectContaining({
      action: "DELETE",
      details: expect.objectContaining({ type: "TENANT_LEDGER_IMPORT_CANCEL", batchId, deleted: 1 }),
    }));
    const again = await importTenantLedgerStatement(SOCIETY_ID, { tenantId: TENANT_ID, lines: RELEVE });
    expect(again.success).toBe(true);
  });

  it("refuse l'annulation d'un lot dont une ligne est rapprochée d'un virement", async () => {
    const res = await importTenantLedgerStatement(SOCIETY_ID, { tenantId: TENANT_ID, lines: RELEVE });
    store[0].isReconciled = true;
    const cancel = await cancelTenantLedgerImport(SOCIETY_ID, { tenantId: TENANT_ID, batchId: res.data!.batchId });
    expect(cancel.success).toBe(false);
    expect(store).toHaveLength(1);
  });
});

function first(rows: Row[]): Row {
  return rows[0];
}

describe("A202 — montants négatifs", () => {
  it("débit de −100 € puis débit de 100 € : solde 0 € (et non 200 €)", async () => {
    const res = await importTenantLedgerStatement(SOCIETY_ID, {
      tenantId: TENANT_ID,
      lines: [
        { date: "2026-01-01", label: "Contre-passation", debit: "-100", credit: "" },
        { date: "2026-01-02", label: "Loyer", debit: "100", credit: "" },
      ],
    });
    expect(res.success).toBe(true);
    expect(totalStored()).toBe(0);
  });

  it("débit et crédit renseignés tous les deux : refusé sans confirmation", async () => {
    const lines = [{ date: "2026-01-01", label: "Ligne douteuse", debit: "100", credit: "40" }];
    const refused = await importTenantLedgerStatement(SOCIETY_ID, { tenantId: TENANT_ID, lines });
    expect(refused.success).toBe(false);
    expect(refused.error).toContain("débit et un crédit");
    expect(store).toHaveLength(0);
    const ok = await importTenantLedgerStatement(SOCIETY_ID, {
      tenantId: TENANT_ID,
      lines: [{ ...lines[0], confirmAmbiguous: true }],
    });
    expect(ok.success).toBe(true);
    expect(totalStored()).toBe(60);
  });
});

describe("A203 — montant illisible", () => {
  it("« 1.200,50 » est lu 1 200,50 € ; une cellule illisible refuse la ligne (jamais zéro)", async () => {
    const ok = await importTenantLedgerStatement(SOCIETY_ID, {
      tenantId: TENANT_ID,
      lines: [
        { date: "2026-01-01", label: "Loyer", debit: "1.200,50", credit: "" },
        { date: "2026-01-02", label: "Paiement", debit: "", credit: "200" },
      ],
    });
    expect(ok.success).toBe(true);
    expect(totalStored()).toBe(1000.5);

    store = [];
    const bad = await importTenantLedgerStatement(SOCIETY_ID, {
      tenantId: TENANT_ID,
      lines: [
        { date: "2026-01-01", label: "Loyer", debit: "12a", credit: "" },
        { date: "2026-01-02", label: "Paiement", debit: "", credit: "200" },
      ],
    });
    expect(bad.success).toBe(false);
    expect(bad.error).toContain("Ligne 1");
    expect(store).toHaveLength(0);
  });
});

describe("A204 — date inexistante", () => {
  it("le 31/02/2026 est refusé côté serveur (il était enregistré au 03/03/2026)", async () => {
    const res = await importTenantLedgerStatement(SOCIETY_ID, {
      tenantId: TENANT_ID,
      lines: [{ date: "2026-02-31", label: "Loyer", debit: 100, credit: 0 }],
    });
    expect(res.success).toBe(false);
    expect(res.error).toContain("date");
    expect(store).toHaveLength(0);
  });
});

describe("A201 — même solde sur la fiche, le relevé PDF et computeTenantBalances", () => {
  it("facture de 1 000 € + ligne importée de 200 € dont le fichier dit « solde 200 € » : 1 200 € partout, écart signalé", async () => {
    prismaMock.invoice.findMany.mockResolvedValue([
      {
        id: "inv-1", tenantId: TENANT_ID, invoiceNumber: "FAC-2026-001", invoiceType: "APPEL_LOYER", status: "EN_ATTENTE",
        issueDate: new Date("2026-01-01T00:00:00Z"), dueDate: new Date("2026-01-05T00:00:00Z"),
        periodStart: null, periodEnd: null, totalHT: 1000, totalVAT: 0, totalTTC: 1000, creditNoteFor: null, payments: [],
      },
    ] as never);
    const res = await importTenantLedgerStatement(SOCIETY_ID, {
      tenantId: TENANT_ID,
      lines: [{ date: "2026-02-01", label: "Frais repris", debit: 200, credit: 0, balanceAfter: 200 }],
    });
    expect(res.success).toBe(true);

    const statement = await getTenantAccountStatement(SOCIETY_ID, TENANT_ID);
    expect(statement?.balance).toBe(1200);

    const movements = buildStatementMovements(
      statement!.invoices.map((i) => ({
        id: i.id, invoiceNumber: i.invoiceNumber, invoiceType: i.invoiceType, status: i.status,
        issueDate: i.issueDate.toISOString(), dueDate: i.dueDate.toISOString(),
        periodStart: null, periodEnd: null, totalTTC: i.totalTTC,
      })),
      statement!.adjustments.map((a) => ({
        id: a.id, label: a.label, amount: a.amount, dueDate: a.dueDate.toISOString(), reference: a.reference,
        periodLabel: a.periodLabel, periodStart: null, periodEnd: null, notes: a.notes, balanceAfter: a.balanceAfter,
      })),
      [],
      [],
    );
    expect(summarizeStatement(movements).balance).toBe(1200);
    expect(movements[movements.length - 1]).toEqual(expect.objectContaining({ balance: 1200, fileBalance: 200 }));

    const balances = await computeTenantBalances(SOCIETY_ID, [TENANT_ID]);
    expect(balances.get(TENANT_ID)).toBe(1200);
  });
});
