import { describe, expect, it } from "vitest";
import {
  computeExpectedManagementAmounts,
  computeManagementFee,
  type ExpectedAmountsLease,
} from "@/lib/management-fees";

const baseLease = (overrides: Partial<ExpectedAmountsLease> = {}): ExpectedAmountsLease => ({
  paymentFrequency: "MENSUEL",
  currentRentHT: 1000,
  vatApplicable: false,
  vatRate: null,
  managementFeeType: "POURCENTAGE",
  managementFeeValue: 5,
  managementFeeBasis: "LOYER_HT",
  managementFeeVatRate: 20,
  chargeProvisions: [],
  ...overrides,
});

describe("computeManagementFee — honoraires d'un appel de loyer", () => {
  it("sans honoraires configurés : zéro", () => {
    expect(computeManagementFee(baseLease({ managementFeeType: null }), 1000, 0, 1000)).toEqual({
      feeHT: 0,
      feeVAT: 0,
      feeTTC: 0,
    });
  });

  it("pourcentage du total TTC, TVA des honoraires sur les seuls honoraires", () => {
    expect(
      computeManagementFee(baseLease({ managementFeeBasis: "TOTAL_TTC" }), 1000, 200, 1200),
    ).toEqual({ feeHT: 60, feeVAT: 12, feeTTC: 72 });
  });

  it("forfait par appel et TVA par défaut à 20 %", () => {
    expect(
      computeManagementFee(
        baseLease({ managementFeeType: "FORFAIT", managementFeeValue: 50, managementFeeVatRate: null }),
        1000,
        0,
        1000,
      ),
    ).toEqual({ feeHT: 50, feeVAT: 10, feeTTC: 60 });
  });
});

describe("computeExpectedManagementAmounts — moteur unique aligné sur la facturation", () => {
  it("A34 : bail trimestriel de 3 000 €, 5 % HT, TVA 20 % → 3 000 € de loyer et 180 € d'honoraires TTC sur le trimestre", () => {
    const result = computeExpectedManagementAmounts(
      baseLease({ paymentFrequency: "TRIMESTRIEL", currentRentHT: 3000 }),
      3,
    );
    expect(result.expectedRent).toBe(3000);
    expect(result.expectedFees).toBe(180);
    expect(result.periods).toBe(1);
  });

  it("A35 : loyer 1 000 €, provisions 200 € sans TVA, 5 % du total TTC → 72,00 € comme la facturation", () => {
    const lease = baseLease({
      managementFeeBasis: "TOTAL_TTC",
      chargeProvisions: [{ monthlyAmount: 200, vatRate: 0 }],
    });
    const result = computeExpectedManagementAmounts(lease, 1);
    // Même calcul que l'appel de loyer : total TTC = 1 000 + 200 (provisions à 0 %).
    const billing = computeManagementFee(lease, 1000, 200, 1200);
    expect(result.expectedFees).toBe(72);
    expect(result.expectedFees).toBe(billing.feeTTC);
    expect(result.expectedProvisions).toBe(200);
  });

  it("provisions mensuelles × mois de l'échéance, à leur propre taux de TVA", () => {
    const result = computeExpectedManagementAmounts(
      baseLease({
        paymentFrequency: "TRIMESTRIEL",
        currentRentHT: 3000,
        vatApplicable: true,
        vatRate: 20,
        managementFeeBasis: "LOYER_CHARGES_HT",
        chargeProvisions: [{ monthlyAmount: 100, vatRate: 20 }],
      }),
      3,
    );
    expect(result.expectedRent).toBe(3600);
    expect(result.expectedProvisions).toBe(360);
    // 5 % × (3 000 + 300) = 165 HT → 198 TTC
    expect(result.expectedFees).toBe(198);
  });

  it("forfait facturé par échéance : un trimestre de bail mensuel compte trois forfaits, un trimestre de bail trimestriel un seul", () => {
    const forfait = { managementFeeType: "FORFAIT", managementFeeValue: 50 } as const;
    expect(computeExpectedManagementAmounts(baseLease({ ...forfait }), 3).expectedFees).toBe(180);
    expect(
      computeExpectedManagementAmounts(baseLease({ ...forfait, paymentFrequency: "TRIMESTRIEL" }), 3).expectedFees,
    ).toBe(60);
  });

  it("sans honoraires configurés : honoraires attendus nuls (null)", () => {
    expect(computeExpectedManagementAmounts(baseLease({ managementFeeValue: null }), 1).expectedFees).toBeNull();
  });
});
