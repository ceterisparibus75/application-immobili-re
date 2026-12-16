// Audit du 16/12/2026 — A516 à A520 : génération automatique des appels de loyer.
// Scénarios de l'audit rejoués sur une base simulée en mémoire (pièces, verrou
// consultatif par clé, transport courriel simulé) : chaque scénario est inversé,
// le défaut ne doit plus se produire.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const { sendDraftsReadyEmail } = vi.hoisted(() => ({
  sendDraftsReadyEmail: vi.fn(async (_params: unknown) => ({ success: true as boolean, error: undefined as string | undefined })),
}));
vi.mock("@/lib/env", () => ({ env: process.env }));
vi.mock("@/lib/email", () => ({ sendDraftsReadyEmail }));
vi.mock("@/lib/notification-preferences-server", () => ({
  filterRecipientsByPreference: async (ids: string[]) => ids,
}));

import { GET } from "./route";

const d = (y: number, m: number, day: number) => new Date(y, m - 1, day);
const key = (x: Date | null | undefined) =>
  x ? `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}` : null;

type Row = Record<string, unknown> & { id: string };
let invoices: Row[] = [];
let leases: Row[] = [];
let seq = 0;

/** Filtre minimal des clauses Prisma utilisées par la tâche. */
function matches(row: Row, where: Record<string, unknown> = {}): boolean {
  return Object.entries(where).every(([field, cond]) => {
    if (field === "society") return true; // NOT_DEMO_SOCIETY : relation ignorée
    const value = row[field] as unknown;
    if (cond && typeof cond === "object" && !(cond instanceof Date)) {
      const c = cond as Record<string, unknown>;
      if ("in" in c && !(c.in as unknown[]).includes(value)) return false;
      if ("notIn" in c && (c.notIn as unknown[]).includes(value)) return false;
      if ("gte" in c && !(value instanceof Date && value >= (c.gte as Date))) return false;
      if ("lte" in c && !(value instanceof Date && value <= (c.lte as Date))) return false;
      if ("not" in c && c.not === null && value == null) return false;
      return true;
    }
    if (cond instanceof Date) return value instanceof Date && value.getTime() === cond.getTime();
    return value === cond;
  });
}

// Verrou consultatif simulé : une file par clé, libérée à la fin de la transaction.
const locks = new Map<string, Promise<void>>();
let lockCalls: string[] = [];

/** Barrière de l'audit : la lecture des pièces attend la seconde exécution (ou 50 ms). */
let barrier: null | { count: number; release: () => void; gate: Promise<void> } = null;

function installFakeDb() {
  prismaMock.lease.findMany.mockImplementation((async () => leases) as never);
  prismaMock.invoiceGenerationExclusion.findMany.mockResolvedValue([] as never);
  prismaMock.invoice.findMany.mockImplementation((async (args: { where?: Record<string, unknown> }) => {
    const rows = invoices.filter((r) => matches(r, args?.where)).map((r) => {
      const owner = leases.find((l) => l.id === r.leaseId);
      return { ...r, creditNotes: [], tenant: owner?.tenant, lease: owner ? { lot: owner.lot } : null };
    });
    if (barrier && args?.where?.periodStart) {
      if (++barrier.count === 2) barrier.release();
      await Promise.race([barrier.gate, new Promise((r) => setTimeout(r, 50))]);
    }
    return rows;
  }) as never);
  prismaMock.invoice.create.mockImplementation((async (args: { data: Record<string, unknown> }) => {
    const row: Row = { id: `inv-${++seq}`, invoiceNumber: null, createdAt: new Date(), ...args.data };
    invoices.push(row);
    return row;
  }) as never);
  prismaMock.invoice.updateMany.mockImplementation((async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
    const targets = invoices.filter((r) => matches(r, args.where));
    targets.forEach((r) => Object.assign(r, args.data));
    return { count: targets.length };
  }) as never);
  prismaMock.$transaction.mockImplementation((async (fn: (tx: unknown) => Promise<unknown>) => {
    const held: Array<() => void> = [];
    const tx = {
      invoice: prismaMock.invoice,
      invoiceGenerationExclusion: prismaMock.invoiceGenerationExclusion,
      $executeRaw: async (_strings: TemplateStringsArray, ...values: unknown[]) => {
        const k = String(values[0]);
        lockCalls.push(k);
        const previous = locks.get(k) ?? Promise.resolve();
        let release!: () => void;
        const mine = new Promise<void>((r) => (release = r));
        locks.set(k, previous.then(() => mine));
        await previous;
        held.push(release);
        return 1;
      },
    };
    try {
      return await fn(tx);
    } finally {
      held.forEach((release) => release());
    }
  }) as never);
  prismaMock.society.findUnique.mockResolvedValue({ name: "SCI Essai" } as never);
  prismaMock.userSociety.findMany.mockResolvedValue([
    { userId: "u1", user: { email: "gestion@example.org", firstName: "Gaëlle", lastName: "Gestion" } },
  ] as never);
}

function lease(overrides: Record<string, unknown> = {}): Row {
  return {
    id: "lease-1",
    societyId: "society-1",
    tenantId: "tenant-1",
    startDate: d(2025, 1, 1),
    entryDate: null,
    endDate: d(2029, 1, 1),
    exitDate: null,
    status: "EN_COURS",
    paymentFrequency: "MENSUEL",
    billingTerm: "A_ECHOIR",
    billingAnchorMonth: null,
    billingAnchorDay: null,
    currentRentHT: 1000,
    vatApplicable: true,
    vatRate: 20,
    rentFreeMonths: 0,
    progressiveRent: null,
    rentSteps: [],
    rentRevisions: [],
    amendments: [],
    chargeProvisions: [],
    tenantHistories: [],
    lot: { number: "1", building: { name: "Essai" } },
    tenant: { entityType: "PERSONNE_PHYSIQUE", companyName: null, firstName: null, lastName: "Fictif" },
    ...overrides,
  };
}

async function run(y: number, m: number, day: number) {
  vi.setSystemTime(new Date(y, m - 1, day, 8));
  const res = await GET(
    new Request("http://localhost/api/cron/generate-drafts", { headers: { authorization: "Bearer cron-secret" } }) as never,
  );
  return res.json();
}

const summary = () =>
  invoices.map((i) => ({
    periodStart: key(i.periodStart as Date),
    periodEnd: key(i.periodEnd as Date),
    dueDate: key(i.dueDate as Date),
    totalTTC: i.totalTTC,
    status: i.status,
  }));

describe("generate-drafts — audit A516 à A520", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    process.env.CRON_SECRET = "cron-secret";
    invoices = [];
    leases = [];
    seq = 0;
    barrier = null;
    locks.clear();
    lockCalls = [];
    sendDraftsReadyEmail.mockReset();
    sendDraftsReadyEmail.mockResolvedValue({ success: true, error: undefined });
    installFakeDb();
  });

  it("A516 — deux passages simultanés le 20/04 ne créent qu'un brouillon de mai, sous verrou du bail", async () => {
    leases = [lease()];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    barrier = { count: 0, release, gate };

    const results = await Promise.all([run(2026, 4, 20), run(2026, 4, 20)]);
    barrier = null;

    expect(summary()).toEqual([
      { periodStart: "2026-05-01", periodEnd: "2026-05-31", dueDate: "2026-05-01", totalTTC: 1200, status: "BROUILLON" },
    ]);
    expect(results.map((r) => r.created).sort()).toEqual([0, 1]);
    expect(results.map((r) => r.alreadyIssued).sort()).toEqual([0, 1]);
    expect(lockCalls).toEqual(["rent-call:lease-1", "rent-call:lease-1"]);
  });

  it("A516 — un brouillon annulé est réémis au passage suivant (la garde ne bloque que les appels actifs)", async () => {
    leases = [lease()];
    await run(2026, 4, 20);
    invoices[0]!.status = "ANNULEE";
    const body = await run(2026, 4, 21);
    expect(body.created).toBe(1);
    expect(summary().map((i) => i.status)).toEqual(["ANNULEE", "BROUILLON"]);
  });

  it("A517 — bail trimestriel au 01/02/2026 : le 1er trimestre partiel (février-mars) a son brouillon", async () => {
    leases = [lease({ startDate: d(2026, 2, 1), paymentFrequency: "TRIMESTRIEL", currentRentHT: 3000 })];
    for (let n = 0; n < 92; n++) {
      const day = new Date(2025, 11, 16 + n);
      await run(day.getFullYear(), day.getMonth() + 1, day.getDate());
    }
    // 59 jours occupés sur 90 : 3 000 × 59 / 90 = 1 966,67 € HT, TVA 20 % → 2 360 € TTC.
    expect(summary()).toEqual([
      { periodStart: "2026-01-01", periodEnd: "2026-03-31", dueDate: "2026-02-01", totalTTC: 2360, status: "BROUILLON" },
      { periodStart: "2026-04-01", periodEnd: "2026-06-30", dueDate: "2026-04-01", totalTTC: 3600, status: "BROUILLON" },
    ]);
  });

  it("A518 — à terme à échoir, ancrage au 1er juillet : le 20/06/2026 vise le cycle du 01/07/2026 au 30/06/2027", async () => {
    leases = [lease({ paymentFrequency: "ANNUEL", billingAnchorMonth: 7, billingAnchorDay: 1 })];
    const body = await run(2026, 6, 20);
    expect(body.created).toBe(1);
    expect(summary()).toEqual([
      { periodStart: "2026-07-01", periodEnd: "2027-06-30", dueDate: "2026-07-01", totalTTC: 1200, status: "BROUILLON" },
    ]);
  });

  it("A518 — bail annuel débutant le 01/07/2026 : le premier cycle est créé le 20/06/2026", async () => {
    leases = [lease({ startDate: d(2026, 7, 1), paymentFrequency: "ANNUEL", billingAnchorMonth: 7, billingAnchorDay: 1 })];
    await run(2026, 6, 20);
    expect(summary()).toEqual([
      { periodStart: "2026-07-01", periodEnd: "2027-06-30", dueDate: "2026-07-01", totalTTC: 1200, status: "BROUILLON" },
    ]);
  });

  it("A518 (non-régression) — à terme échu, ancrage au 1er juillet : le cycle qui s'achève le 30/06/2026, exigible le 01/07", async () => {
    leases = [lease({ paymentFrequency: "ANNUEL", billingTerm: "ECHU", billingAnchorMonth: 7, billingAnchorDay: 1 })];
    await run(2026, 6, 20);
    expect(summary()).toEqual([
      { periodStart: "2025-07-01", periodEnd: "2026-06-30", dueDate: "2026-07-01", totalTTC: 1200, status: "BROUILLON" },
    ]);
  });

  it("A519 — à terme échu, le 20/04 : avril (exigible le 01/05) est créé, mai (exigible le 01/06) ne l'est pas", async () => {
    leases = [lease({ billingTerm: "ECHU" })];
    await run(2026, 4, 20);
    expect(summary()).toEqual([
      { periodStart: "2026-04-01", periodEnd: "2026-04-30", dueDate: "2026-05-01", totalTTC: 1200, status: "BROUILLON" },
    ]);
  });

  it("A520 — courriel refusé : ni compté envoyé ni oublié, repris le lendemain puis soldé", async () => {
    leases = [lease({ billingTerm: "ECHU" })];
    sendDraftsReadyEmail.mockResolvedValueOnce({ success: false, error: "refus simulé" });

    const first = await run(2026, 4, 20);
    expect(first).toMatchObject({ created: 1, notified: 0, success: false });
    expect(first.errors).toHaveLength(1);
    expect(first.errors[0]).toContain("refus simulé");
    expect(sendDraftsReadyEmail).toHaveBeenCalledTimes(1);

    const second = await run(2026, 4, 21);
    expect(second).toMatchObject({ created: 0, notified: 1, success: true, errors: [] });
    expect(sendDraftsReadyEmail).toHaveBeenCalledTimes(2);
    expect(sendDraftsReadyEmail.mock.calls[1]![0]).toMatchObject({
      to: "gestion@example.org",
      drafts: [expect.objectContaining({ totalTTC: 1200 })],
    });

    const third = await run(2026, 4, 22);
    expect(third).toMatchObject({ created: 0, notified: 0 });
    expect(sendDraftsReadyEmail).toHaveBeenCalledTimes(2);
  });

  it("A520 — un brouillon validé entre-temps n'est plus annoncé", async () => {
    leases = [lease({ billingTerm: "ECHU" })];
    sendDraftsReadyEmail.mockResolvedValueOnce({ success: false, error: "refus simulé" });
    await run(2026, 4, 20);
    invoices[0]!.status = "VALIDEE";
    const second = await run(2026, 4, 21);
    expect(second).toMatchObject({ notified: 0, errors: [] });
    expect(sendDraftsReadyEmail).toHaveBeenCalledTimes(1);
    expect(invoices[0]!.draftNotificationPendingAt).toBeNull();
  });
});
