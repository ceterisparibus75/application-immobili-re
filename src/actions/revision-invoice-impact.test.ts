import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));

import { mockAuthSession, mockUnauthenticated } from "@/test/helpers";
import { prismaMock } from "@/test/mocks/prisma";
import { createAuditLog } from "@/lib/audit";
import { getRevisionInvoiceImpact, recalculateDraftsForRevision } from "./revision-invoice-impact";

const SOCIETY_ID = "clh3x2z4k0001qh8g7z1y2v3t";
const REVISION_ID = "clh3x2z4k0005qh8g7z1y2v3t";
const LEASE_ID = "clh3x2z4k0003qh8g7z1y2v3t";
const INV_JAN = "clh3x2z4k0010qh8g7z1y2v3t";
const INV_FEB = "clh3x2z4k0011qh8g7z1y2v3t";
const INV_MAR = "clh3x2z4k0012qh8g7z1y2v3t";
const INV_UNKNOWN = "clh3x2z4k0013qh8g7z1y2v3t";

const EFFECT = new Date(2027, 0, 1);

const revision = {
  id: REVISION_ID,
  leaseId: LEASE_ID,
  effectiveDate: EFFECT,
  previousRentHT: 1000,
  newRentHT: 1050,
  isValidated: true,
};

function lease(overrides: Record<string, unknown> = {}) {
  return {
    id: LEASE_ID,
    tenantId: "tenant-1",
    tenant: { defaultInvoiceNote: null },
    startDate: new Date(2020, 0, 1),
    entryDate: null,
    paymentFrequency: "MENSUEL",
    billingTerm: "A_ECHOIR",
    currentRentHT: 1050,
    vatApplicable: true,
    vatRate: 20,
    rentFreeMonths: 0,
    progressiveRent: null,
    rentSteps: [],
    rentRevisions: [{ effectiveDate: EFFECT, previousRentHT: 1000, newRentHT: 1050 }],
    isThirdPartyManaged: false,
    managementFeeType: null,
    managementFeeValue: null,
    managementFeeBasis: null,
    managementFeeVatRate: null,
    chargeProvisions: [{ monthlyAmount: 100, vatRate: 20, label: "Provision charges" }],
    lot: { number: "A1", building: { name: "Immeuble" } },
    ...overrides,
  };
}

function invoice(id: string, month: number, status: string, sentAt: Date | null, totalHT: number) {
  return {
    id,
    invoiceNumber: status === "BROUILLON" ? null : `FAC-${id.slice(-4)}`,
    status,
    periodStart: new Date(2027, month, 1),
    periodEnd: new Date(2027, month + 1, 0),
    sentAt,
    totalHT,
    totalTTC: Math.round(totalHT * 1.2 * 100) / 100,
  };
}

// Brouillons générés avant la validation : ancien loyer 1000 + 100 de charges
const impactedInvoices = [
  invoice(INV_JAN, 0, "BROUILLON", null, 1100),
  invoice(INV_FEB, 1, "VALIDEE", null, 1100),
  invoice(INV_MAR, 2, "ENVOYEE", new Date(2027, 1, 20), 1100),
];

beforeEach(() => {
  vi.mocked(createAuditLog).mockClear();
  mockAuthSession("COMPTABLE", SOCIETY_ID);
  prismaMock.rentRevision.findFirst.mockImplementation(((args: { where: { id?: string } }) =>
    Promise.resolve(args.where.id ? revision : null)) as never);
  prismaMock.lease.findFirst.mockResolvedValue(lease() as never);
  prismaMock.invoice.findMany.mockResolvedValue(impactedInvoices as never);
  prismaMock.$transaction.mockImplementation((async (fn: (tx: typeof prismaMock) => Promise<unknown>) =>
    fn(prismaMock)) as never);
  prismaMock.invoice.updateMany.mockResolvedValue({ count: 1 } as never);
  prismaMock.invoiceLine.deleteMany.mockResolvedValue({ count: 2 } as never);
  prismaMock.invoiceLine.createMany.mockResolvedValue({ count: 2 } as never);
});

describe("getRevisionInvoiceImpact", () => {
  it("refuse un utilisateur non authentifié", async () => {
    mockUnauthenticated();
    const r = await getRevisionInvoiceImpact(SOCIETY_ID, REVISION_ID);
    expect(r.success).toBe(false);
  });

  it("refuse une révision non validée", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue({ ...revision, isValidated: false } as never);
    const r = await getRevisionInvoiceImpact(SOCIETY_ID, REVISION_ID);
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/validée/);
  });

  it("retourne une erreur si la révision est introuvable dans la société", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(null);
    const r = await getRevisionInvoiceImpact(SOCIETY_ID, REVISION_ID);
    expect(r).toEqual({ success: false, error: "Révision introuvable" });
  });

  it("classe les factures et calcule ancien / nouveau montant", async () => {
    const r = await getRevisionInvoiceImpact(SOCIETY_ID, REVISION_ID);
    expect(r.success).toBe(true);
    const data = r.data!;

    // Périmètre : appels de loyer du bail dont la période finit à/après l'effet
    expect(prismaMock.invoice.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          societyId: SOCIETY_ID,
          leaseId: LEASE_ID,
          invoiceType: "APPEL_LOYER",
          periodEnd: { gte: EFFECT },
        }),
      }),
    );

    expect(data.recalculable.map((i) => i.invoiceId)).toEqual([INV_JAN]);
    expect(data.validatedUnsent.map((i) => i.invoiceId)).toEqual([INV_FEB]);
    expect(data.toRegularize.map((i) => i.invoiceId)).toEqual([INV_MAR]);

    const jan = data.recalculable[0];
    expect(jan.currentTotalHT).toBe(1100);
    expect(jan.expectedTotalHT).toBe(1150);
    expect(jan.expectedTotalTTC).toBe(1380);
    expect(jan.differenceTTC).toBe(60);
    expect(jan.changed).toBe(true);

    // Les factures envoyées sont listées avec l'écart, sans être modifiées
    expect(data.toRegularize[0].differenceTTC).toBe(60);
    expect(prismaMock.invoice.updateMany).not.toHaveBeenCalled();
  });

  it("une facture déjà au bon montant n'est pas marquée modifiée", async () => {
    prismaMock.invoice.findMany.mockResolvedValue([invoice(INV_JAN, 0, "BROUILLON", null, 1150)] as never);
    const r = await getRevisionInvoiceImpact(SOCIETY_ID, REVISION_ID);
    expect(r.data!.recalculable[0].changed).toBe(false);
  });

  it("révision prenant effet en cours de période : montant attendu ventilé", async () => {
    const midMonth = new Date(2027, 0, 16);
    prismaMock.rentRevision.findFirst.mockImplementation(((args: { where: { id?: string } }) =>
      Promise.resolve(
        args.where.id
          ? { ...revision, effectiveDate: midMonth }
          : { effectiveDate: midMonth, previousRentHT: 1000, newRentHT: 1050 },
      )) as never);
    prismaMock.lease.findFirst.mockResolvedValue(lease({
      rentRevisions: [{ effectiveDate: midMonth, previousRentHT: 1000, newRentHT: 1050 }],
    }) as never);
    prismaMock.invoice.findMany.mockResolvedValue([invoice(INV_JAN, 0, "BROUILLON", null, 1100)] as never);

    const r = await getRevisionInvoiceImpact(SOCIETY_ID, REVISION_ID);
    const expectedRent = Math.round(1000 * 15 / 31 * 100) / 100 + Math.round(1050 * 16 / 31 * 100) / 100;
    expect(r.data!.recalculable[0].expectedTotalHT).toBeCloseTo(expectedRent + 100, 2);
  });
});

describe("recalculateDraftsForRevision", () => {
  it("refuse un rôle LECTURE", async () => {
    mockAuthSession("LECTURE", SOCIETY_ID);
    const r = await recalculateDraftsForRevision(SOCIETY_ID, REVISION_ID, [INV_JAN]);
    expect(r.success).toBe(false);
    expect(prismaMock.invoice.updateMany).not.toHaveBeenCalled();
  });

  it("valide les entrées", async () => {
    const r = await recalculateDraftsForRevision(SOCIETY_ID, REVISION_ID, []);
    expect(r.success).toBe(false);
  });

  it("recalcule uniquement les brouillons et ignore les factures émises", async () => {
    const r = await recalculateDraftsForRevision(SOCIETY_ID, REVISION_ID, [INV_JAN, INV_FEB, INV_MAR, INV_UNKNOWN]);

    expect(r.success).toBe(true);
    expect(r.data!.updated).toEqual([{ invoiceId: INV_JAN, previousTotalTTC: 1320, totalTTC: 1380 }]);
    expect(r.data!.skipped.map((s) => s.invoiceId)).toEqual([INV_FEB, INV_MAR, INV_UNKNOWN]);
    expect(r.data!.skipped[0].reason).toMatch(/régularisation manuelle/);
    expect(r.data!.skipped[2].reason).toMatch(/périmètre/);

    expect(prismaMock.invoice.updateMany).toHaveBeenCalledTimes(1);
    expect(prismaMock.invoice.updateMany).toHaveBeenCalledWith({
      where: { id: INV_JAN, societyId: SOCIETY_ID, status: "BROUILLON" },
      data: expect.objectContaining({ totalHT: 1150, totalTTC: 1380, isThirdPartyManaged: false }),
    });
    expect(prismaMock.invoiceLine.deleteMany).toHaveBeenCalledWith({ where: { invoiceId: INV_JAN } });
    const created = (prismaMock.invoiceLine.createMany.mock.calls[0][0] as unknown as {
      data: Array<{ invoiceId: string; totalHT: number }>;
    }).data;
    expect(created.map((l) => l.totalHT)).toEqual([1050, 100]);
    expect(created.every((l) => l.invoiceId === INV_JAN)).toBe(true);

    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        entity: "Invoice",
        entityId: INV_JAN,
        details: expect.objectContaining({ event: "RECALCULATE_FOR_RENT_REVISION", revisionId: REVISION_ID }),
      }),
    );
  });

  it("annule tout si un brouillon a été validé entre-temps", async () => {
    prismaMock.invoice.updateMany.mockResolvedValue({ count: 0 } as never);
    const r = await recalculateDraftsForRevision(SOCIETY_ID, REVISION_ID, [INV_JAN]);
    expect(r).toEqual({ success: false, error: "Erreur lors du recalcul des brouillons" });
    expect(createAuditLog).not.toHaveBeenCalled();
  });

  it("refuse une révision non validée", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue({ ...revision, isValidated: false } as never);
    const r = await recalculateDraftsForRevision(SOCIETY_ID, REVISION_ID, [INV_JAN]);
    expect(r.success).toBe(false);
    expect(prismaMock.invoice.updateMany).not.toHaveBeenCalled();
  });
});
