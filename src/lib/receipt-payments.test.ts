import { describe, it, expect } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import { loadReceiptPayments, receiptPaidAt, receiptPayments, rentCallForReceiptWhere } from "./receipt-payments";

const P = { periodStart: new Date("2026-11-01T00:00:00Z"), periodEnd: new Date("2026-11-30T00:00:00Z") };
const quittance = (overrides: Record<string, unknown> = {}) => ({
  societyId: "soc-1",
  tenantId: "t-1",
  leaseId: "bail-1",
  ...P,
  totalTTC: 800,
  dueDate: new Date("2026-11-08T00:00:00Z"),
  payments: [] as Array<{ paidAt: Date; method: string | null; amount: number }>,
  ...overrides,
});

describe("rentCallForReceiptWhere", () => {
  it("appel de loyer du même locataire et de la même période, hors brouillon et annulé", () => {
    expect(rentCallForReceiptWhere(quittance())).toEqual({
      societyId: "soc-1",
      tenantId: "t-1",
      leaseId: "bail-1",
      invoiceType: "APPEL_LOYER",
      ...P,
      status: { notIn: ["BROUILLON", "ANNULEE"] },
    });
  });
  it("ne recherche pas tous les baux si la quittance est sans bail", () => {
    expect(rentCallForReceiptWhere(quittance({ leaseId: null })).leaseId).toBeNull();
  });
  it("exige une société", () => {
    expect(() => rentCallForReceiptWhere(quittance({ societyId: "" }))).toThrow(/société obligatoire/);
  });
});

describe("receiptPayments", () => {
  it("après reprise : règlements de l'appel de loyer, triés par date", () => {
    const rows = receiptPayments(quittance(), [
      { paidAt: new Date("2026-11-10T00:00:00Z"), method: "virement", amount: 300 },
      { paidAt: "2026-11-05T00:00:00.000Z", method: null, amount: 500 },
    ]);
    expect(rows.map((r) => r.amount)).toEqual([500, 300]);
    expect(receiptPaidAt(rows)).toEqual(new Date("2026-11-10T00:00:00Z"));
  });
  it("avant reprise : l'appel prime sur la copie portée par la quittance (jamais compté deux fois)", () => {
    const rows = receiptPayments(
      quittance({ payments: [{ paidAt: new Date("2026-11-08T00:00:00Z"), method: "virement", amount: 800 }] }),
      [{ paidAt: new Date("2026-11-08T00:00:00Z"), method: "virement", amount: 800 }],
    );
    expect(rows).toHaveLength(1);
    expect(rows.reduce((s, r) => s + r.amount, 0)).toBe(800);
  });
  it("appel introuvable : paiement propre ancien, sinon règlement reconstitué (date de la quittance)", () => {
    const ancien = receiptPayments(quittance({ payments: [{ paidAt: new Date("2026-11-07T00:00:00Z"), method: "chèque", amount: 800 }] }), null);
    expect(ancien[0]).toMatchObject({ method: "chèque", amount: 800 });
    const reconstitue = receiptPayments(quittance(), []);
    expect(reconstitue).toEqual([{ paidAt: new Date("2026-11-08T00:00:00Z"), method: null, amount: 800 }]);
  });
  it("aucun règlement : pas de date", () => {
    expect(receiptPaidAt([])).toBeNull();
  });
});

describe("loadReceiptPayments", () => {
  it("lit l'appel de loyer constaté", async () => {
    prismaMock.invoice.findFirst.mockResolvedValueOnce({
      payments: [{ paidAt: new Date("2026-11-09T00:00:00Z"), method: "virement", amount: 800 }],
    } as never);
    const rows = await loadReceiptPayments(quittance());
    expect(rows).toEqual([{ paidAt: new Date("2026-11-09T00:00:00Z"), method: "virement", amount: 800 }]);
    const args = prismaMock.invoice.findFirst.mock.calls[0]![0] as { where: Record<string, unknown> };
    expect(args.where).toMatchObject({ invoiceType: "APPEL_LOYER", tenantId: "t-1" });
  });
  it("sans appel : règlement reconstitué", async () => {
    prismaMock.invoice.findFirst.mockResolvedValueOnce(null as never);
    const rows = await loadReceiptPayments(quittance());
    expect(rows).toHaveLength(1);
    expect(rows[0]!.amount).toBe(800);
  });
});
