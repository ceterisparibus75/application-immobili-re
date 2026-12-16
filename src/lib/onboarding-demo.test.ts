// Données de démonstration (audit Codex du 16/12/2026, A214 et A215), testées
// par la route POST /api/onboarding/demo.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import { getLeaseLegalIssues } from "@/validations/lease-legal";
import { addUtcMonthsClamped } from "@/lib/date-months";

vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/encryption", () => ({ encrypt: vi.fn(() => "iban-chiffre") }));
vi.mock("@/lib/api-society", () => ({
  requireActiveSocietyRouteContext: vi.fn(),
}));

import { requireActiveSocietyRouteContext } from "@/lib/api-society";
import { POST } from "@/app/api/onboarding/demo/route";

const SOCIETY_ID = "society-1";
let inTransaction = false;
const writesOutsideTransaction: string[] = [];

function trackWrite(name: string, result: unknown) {
  return (async () => {
    if (!inTransaction) writesOutsideTransaction.push(name);
    return result;
  }) as never;
}

beforeEach(() => {
  inTransaction = false;
  writesOutsideTransaction.length = 0;
  vi.mocked(requireActiveSocietyRouteContext).mockResolvedValue({ societyId: SOCIETY_ID, userId: "user-1" } as never);
  prismaMock.$transaction.mockImplementation((async (fn: (tx: typeof prismaMock) => Promise<unknown>) => {
    inTransaction = true;
    try {
      return await fn(prismaMock);
    } finally {
      inTransaction = false;
    }
  }) as never);
  prismaMock.building.count.mockResolvedValue(0 as never);
  prismaMock.building.create.mockImplementation(trackWrite("building", { id: "cbuilding" }));
  prismaMock.lot.create.mockImplementation(trackWrite("lot", { id: "clot" }));
  prismaMock.lot.findFirst.mockResolvedValue(null);
  prismaMock.tenant.create.mockImplementation(trackWrite("tenant", { id: "ctenant" }));
  prismaMock.lease.findMany.mockResolvedValue([] as never);
  prismaMock.lease.create.mockImplementation(trackWrite("lease", { id: "clease" }));
  prismaMock.leaseTenantHistory.create.mockImplementation(trackWrite("leaseTenantHistory", {}));
  prismaMock.lot.updateMany.mockImplementation(trackWrite("lot.updateMany", { count: 1 }));
  prismaMock.lot.update.mockImplementation(trackWrite("lot.update", {}));
  prismaMock.invoice.create.mockImplementation(trackWrite("invoice", { id: "cinvoice" }));
  prismaMock.bankAccount.create.mockImplementation(trackWrite("bankAccount", { id: "cbank" }));
  prismaMock.bankTransaction.create.mockImplementation(trackWrite("bankTransaction", { id: "ctx" }));
  prismaMock.payment.create.mockImplementation(trackWrite("payment", { id: "cpayment", amount: 850 }));
  prismaMock.bankReconciliation.create.mockImplementation(trackWrite("bankReconciliation", {}));
});

describe("A214 — démonstration créée dans une seule transaction", () => {
  it("toutes les écritures ont lieu dans la transaction", async () => {
    const res = await POST();
    expect(res.status).toBe(200);
    expect(writesOutsideTransaction).toEqual([]);
    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
  });

  it("interruption pendant la création : erreur claire, puis nouvelle tentative qui crée tout (et non « données existantes »)", async () => {
    prismaMock.bankTransaction.create.mockRejectedValueOnce(new Error("connexion perdue"));
    const failed = await POST();
    expect(failed.status).toBe(500);
    expect((await failed.json()).error).toContain("Aucune donnée partielle");
    expect(writesOutsideTransaction).toEqual([]);

    // La transaction annulée n'a rien laissé : l'immeuble n'existe pas.
    const retry = await POST();
    const body = await retry.json();
    expect(body.data.message).toBe("Données de démonstration créées");
  });

  it("paiement marqué rapproché uniquement avec son rapprochement, au marqueur du rapprochement bancaire", async () => {
    await POST();
    const payment = prismaMock.payment.create.mock.calls[0][0].data as { isReconciled: boolean; notes: string; amount: number };
    expect(payment.isReconciled).toBe(true);
    expect(payment.notes).toBe("Paiement créé par le rapprochement bancaire");
    expect(prismaMock.bankReconciliation.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ paymentId: "cpayment", transactionId: "ctx", amount: payment.amount, isValidated: true }),
    });
  });

  it("société qui a déjà des immeubles : rien n'est créé", async () => {
    prismaMock.building.count.mockResolvedValue(1 as never);
    const res = await POST();
    expect((await res.json()).data.message).toBe("Des données existent déjà");
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });
});

describe("A215 — bail de démonstration cohérent", () => {
  it("habitation sans TVA, durée cohérente avec les dates, contrôles légaux respectés, LeaseLot créé", async () => {
    await POST();
    const lease = prismaMock.lease.create.mock.calls[0][0].data as {
      leaseType: string; vatApplicable: boolean; vatRate: number; durationMonths: number;
      startDate: Date; endDate: Date; baseRentHT: number; depositAmount: number; paymentFrequency: string;
      leaseLots: { create: { lotId: string; isPrimary: boolean }[] };
    };
    expect(lease.leaseType).toBe("HABITATION");
    expect(lease.vatApplicable).toBe(false);
    expect(lease.vatRate).toBe(0);
    expect(lease.endDate.getTime()).toBe(addUtcMonthsClamped(lease.startDate, lease.durationMonths).getTime());
    expect(lease.leaseLots.create).toEqual([{ lotId: "clot", isPrimary: true }]);
    const legal = getLeaseLegalIssues({ ...lease, leaseType: "HABITATION", landlordLegalForm: "SCI" });
    expect(legal.errors).toEqual([]);
    expect(prismaMock.leaseTenantHistory.create).toHaveBeenCalled();
  });

  it("appel de loyer : 850 € HT sans TVA → 850 € TTC, comme le moteur de facturation (et non 1 020 €)", async () => {
    await POST();
    const invoice = prismaMock.invoice.create.mock.calls[0][0].data as {
      invoiceType: string; totalHT: number; totalVAT: number; totalTTC: number; lines: { create: { vatRate: number; totalTTC: number }[] };
    };
    expect(invoice.invoiceType).toBe("APPEL_LOYER");
    expect(invoice.totalHT).toBe(850);
    expect(invoice.totalVAT).toBe(0);
    expect(invoice.totalTTC).toBe(850);
    expect(invoice.lines.create.every((l) => l.vatRate === 0)).toBe(true);
    // Cohérence avec le moteur (buildRentCallLines) appliqué au bail créé — valeurs par
    // défaut du schéma (TVA applicable, 20 %) si le bail ne les précise pas.
    const lease = prismaMock.lease.create.mock.calls[0][0].data as { baseRentHT: number; vatApplicable?: boolean; vatRate?: number };
    const engineVatRate = (lease.vatApplicable ?? true) ? (lease.vatRate ?? 20) : 0;
    expect(invoice.totalTTC).toBe(lease.baseRentHT * (1 + engineVatRate / 100));
    const tx = prismaMock.bankTransaction.create.mock.calls[0][0].data as { amount: number };
    expect(tx.amount).toBe(850);
  });

  it("abonnement inactif : refus sans rien créer", async () => {
    const { checkSubscriptionActive } = await import("@/lib/plan-limits");
    vi.mocked(checkSubscriptionActive).mockResolvedValueOnce({ active: false, message: "Votre essai gratuit a expiré." } as never);
    const res = await POST();
    expect(res.status).toBe(400);
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });
});
