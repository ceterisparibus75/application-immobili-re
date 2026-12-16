// Décision du 16/12/2026 (revue R12, audit A516) : la génération manuelle
// (unitaire et par lot) prend le même verrou de bail que la tâche quotidienne
// et relit les appels sous ce verrou ; même règle d'échéance (1ʳᵉ période
// partielle à terme à échoir exigible au jour d'entrée).
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));

import { mockAuthSession } from "@/test/helpers";
import { prismaMock } from "@/test/mocks/prisma";
import { generateBatchInvoices, generateInvoiceFromLease } from "./invoice-generation";

const SOCIETY_ID = "clh3x2z4k0001qh8g7z1y2v3t";
const TENANT_ID = "clh3x2z4k0002qh8g7z1y2v3t";
const LEASE_ID = "clh3x2z4k0003qh8g7z1y2v3t";

type Row = Record<string, unknown> & { id: string };
let invoices: Row[] = [];
let lockCalls: string[] = [];
const locks = new Map<string, Promise<void>>();
let barrier: null | { count: number; release: () => void; gate: Promise<void> } = null;

const lease = (overrides: Record<string, unknown> = {}) => ({
  id: LEASE_ID,
  tenantId: TENANT_ID,
  tenant: { defaultInvoiceNote: null },
  startDate: new Date(2024, 0, 1),
  entryDate: null,
  endDate: null,
  exitDate: null,
  status: "EN_COURS",
  paymentFrequency: "MENSUEL",
  billingTerm: "A_ECHOIR",
  billingAnchorMonth: null,
  billingAnchorDay: null,
  currentRentHT: 800,
  vatApplicable: false,
  vatRate: 0,
  rentFreeMonths: 0,
  progressiveRent: null,
  rentSteps: [],
  rentRevisions: [],
  amendments: [],
  chargeProvisions: [],
  tenantHistories: [],
  isThirdPartyManaged: false,
  managementFeeType: null,
  managementFeeValue: null,
  managementFeeBasis: null,
  managementFeeVatRate: 20,
  lot: { number: "1", building: { name: "Immeuble" } },
  ...overrides,
});

beforeEach(() => {
  mockAuthSession("COMPTABLE", SOCIETY_ID);
  invoices = [];
  lockCalls = [];
  locks.clear();
  barrier = null;
  prismaMock.invoiceGenerationExclusion.findMany.mockResolvedValue([] as never);
  prismaMock.rentRevision.findFirst.mockResolvedValue(null);
  prismaMock.leaseAmendment.findMany.mockResolvedValue([] as never);
  // Lecture des appels actifs : la barrière synchronise les deux exécutions
  // (comme l'audit) ; sous verrou, la seconde attend la fin de la première.
  prismaMock.invoice.findMany.mockImplementation((async () => {
    const rows = invoices.filter((r) => r.status !== "ANNULEE").map((r) => ({ ...r, creditNotes: [] }));
    if (barrier) {
      if (++barrier.count === 2) barrier.release();
      await Promise.race([barrier.gate, new Promise((r) => setTimeout(r, 50))]);
    }
    return rows;
  }) as never);
  prismaMock.invoice.create.mockImplementation((async (args: { data: Record<string, unknown> }) => {
    const row: Row = { id: `inv-${invoices.length + 1}`, invoiceNumber: null, ...args.data };
    invoices.push(row);
    return row;
  }) as never);
  prismaMock.$transaction.mockImplementation((async (fn: (tx: unknown) => Promise<unknown>) => {
    const held: Array<() => void> = [];
    const tx = new Proxy(prismaMock, {
      get(target, prop) {
        if (prop === "$executeRaw") {
          return async (_s: TemplateStringsArray, ...values: unknown[]) => {
            const k = String(values[0]);
            lockCalls.push(k);
            const previous = locks.get(k) ?? Promise.resolve();
            let release!: () => void;
            const mine = new Promise<void>((r) => (release = r));
            locks.set(k, previous.then(() => mine));
            await previous;
            held.push(release);
            return 1;
          };
        }
        return Reflect.get(target, prop);
      },
    });
    try {
      return await fn(tx);
    } finally {
      held.forEach((r) => r());
    }
  }) as never);
});

function withBarrier() {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  barrier = { count: 0, release, gate };
}

describe("génération manuelle sous verrou du bail", () => {
  it("deux générations unitaires simultanées : un seul appel, la seconde est refusée", async () => {
    prismaMock.lease.findFirst.mockResolvedValue(lease() as never);
    withBarrier();
    const results = await Promise.all([
      generateInvoiceFromLease(SOCIETY_ID, { leaseId: LEASE_ID, periodMonth: "2026-05" }),
      generateInvoiceFromLease(SOCIETY_ID, { leaseId: LEASE_ID, periodMonth: "2026-05" }),
    ]);
    expect(invoices).toHaveLength(1);
    expect(results.filter((r) => r.success)).toHaveLength(1);
    expect(results.find((r) => !r.success)?.error).toContain("Un appel de loyer existe déjà");
    expect(lockCalls).toEqual([`rent-call:${LEASE_ID}`, `rent-call:${LEASE_ID}`]);
  });

  it("deux générations par lot simultanées : un seul appel, l'autre compté « déjà émis »", async () => {
    prismaMock.lease.findMany.mockResolvedValue([lease()] as never);
    // La lecture groupée initiale ne voit rien ; seule la relecture sous verrou tranche.
    withBarrier();
    const results = await Promise.all([
      generateBatchInvoices(SOCIETY_ID, { periodMonth: "2026-05" }),
      generateBatchInvoices(SOCIETY_ID, { periodMonth: "2026-05" }),
    ]);
    expect(invoices).toHaveLength(1);
    expect(results.map((r) => r.data?.created).sort()).toEqual([0, 1]);
    expect(results.map((r) => r.data?.alreadyIssued).sort()).toEqual([0, 1]);
  });

  it("1ʳᵉ période partielle à terme à échoir : exigible au jour d'entrée (unitaire et par lot)", async () => {
    const quarterly = lease({ startDate: new Date(2026, 1, 1), paymentFrequency: "TRIMESTRIEL", currentRentHT: 3000 });
    prismaMock.lease.findFirst.mockResolvedValue(quarterly as never);
    const unit = await generateInvoiceFromLease(SOCIETY_ID, { leaseId: LEASE_ID, periodMonth: "2026-01" });
    expect(unit.success).toBe(true);
    expect(invoices[0]).toMatchObject({ dueDate: new Date(2026, 1, 1), totalHT: 1966.67 });

    invoices = [];
    prismaMock.lease.findMany.mockResolvedValue([quarterly] as never);
    const batch = await generateBatchInvoices(SOCIETY_ID, { periodMonth: "2026-01" });
    expect(batch.data?.created).toBe(1);
    expect(invoices[0]).toMatchObject({ dueDate: new Date(2026, 1, 1), totalHT: 1966.67 });
  });
});
