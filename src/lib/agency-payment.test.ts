import { describe, it, expect } from "vitest";
import {
  agencyFeeGap,
  agencyRetainedAmount,
  findReportPaymentGroup,
  reportPaymentGroupKey,
  splitCollectedAmounts,
  sumMatchesAmount,
  toCents,
  withinOneCent,
} from "./agency-payment";
import { thirdPartyManagementFees } from "@/actions/bank-reconciliation-shared";

describe("agencyRetainedAmount — part retenue par l'agence", () => {
  it("honoraires : TTC − net", () => {
    expect(agencyRetainedAmount(1200, 1056)).toBe(144);
    expect(agencyRetainedAmount(580.65, 510.97)).toBe(69.68);
  });
  it("net nul ou négatif : tout le TTC", () => {
    expect(agencyRetainedAmount(1200, 0)).toBe(1200);
    expect(agencyRetainedAmount(1200, -50)).toBe(1200);
  });
  it("rien de retenu si le net couvre le TTC", () => {
    expect(agencyRetainedAmount(1000, 1000)).toBe(0);
    expect(agencyRetainedAmount(1000, 1200)).toBe(0);
  });
});

const pay = (id: string, amount: number, over: Record<string, unknown> = {}) => ({
  id,
  amount,
  reference: "CRG janvier 2025 - janvier 2025",
  collectedByAgency: false,
  invoice: { leaseId: "bail1", isThirdPartyManaged: true },
  ...over,
});

describe("findReportPaymentGroup — règlements d'un même compte rendu", () => {
  it("groupe unique dont la somme égale le virement", () => {
    const group = findReportPaymentGroup([pay("a", 322.58), pay("b", 322.58), pay("c", 354.85), pay("x", 1000, { reference: "CRG décembre 2024 - décembre 2024" })], 1000.01);
    expect(group?.map((p) => p.id)).toEqual(["a", "b", "c"]);
  });
  it("la part retenue par l'agence n'entre jamais dans la somme", () => {
    expect(reportPaymentGroupKey(pay("ag", 144, { collectedByAgency: true }))).toBeNull();
    expect(findReportPaymentGroup([pay("a", 510.97), pay("b", 545.03), pay("ag", 144, { collectedByAgency: true })], 1200)).toBeNull();
    expect(findReportPaymentGroup([pay("a", 510.97), pay("b", 545.03), pay("ag", 144, { collectedByAgency: true })], 1056)?.map((p) => p.id)).toEqual(["a", "b"]);
  });
  it("un seul règlement, autre bail, référence étrangère ou plusieurs groupes possibles : aucun groupe", () => {
    expect(findReportPaymentGroup([pay("a", 1056)], 1056)).toBeNull();
    expect(findReportPaymentGroup([pay("a", 500), pay("b", 556, { invoice: { leaseId: "bail2", isThirdPartyManaged: true } })], 1056)).toBeNull();
    expect(findReportPaymentGroup([pay("a", 500, { reference: "VIR 1" }), pay("b", 556, { reference: "VIR 1" })], 1056)).toBeNull();
    expect(findReportPaymentGroup([
      pay("a", 500), pay("b", 556),
      pay("c", 500, { reference: "CRG février 2025 - février 2025" }), pay("d", 556, { reference: "CRG février 2025 - février 2025" }),
    ], 1056)).toBeNull();
  });
});

describe("thirdPartyManagementFees — honoraires de l'écriture du virement", () => {
  it("additionne les honoraires de toutes les factures, une fois par facture", () => {
    const r = (id: string, fee: number) => ({ payment: { invoice: { id, isThirdPartyManaged: true, managementFeeTTC: fee } } });
    expect(thirdPartyManagementFees([r("i1", 69.68), r("i2", 74.32)])).toBe(144);
    expect(thirdPartyManagementFees([r("i1", 69.68), r("i1", 69.68)])).toBe(69.68);
  });
  it("facture hors gestion de tiers ou sans honoraires : 0", () => {
    expect(thirdPartyManagementFees([{ payment: { invoice: { id: "i", isThirdPartyManaged: false, managementFeeTTC: 10 } } }])).toBe(0);
    expect(thirdPartyManagementFees([{ payment: null }])).toBe(0);
  });
});

describe("comparaisons en centimes entiers", () => {
  it("toCents arrondit au centime, sans erreur de flottant", () => {
    expect(toCents(0.1 + 0.2)).toBe(30);
    expect(toCents(510.97)).toBe(51097);
  });
  it("sumMatchesAmount : somme des règlements égale au virement, à un centime près", () => {
    expect(sumMatchesAmount([{ amount: 0.1 }, { amount: 0.2 }], 0.3)).toBe(true);
    expect(sumMatchesAmount([{ amount: 510.97 }, { amount: 545.03 }], 1056.01)).toBe(true);
    expect(sumMatchesAmount([{ amount: 510.97 }, { amount: 545.03 }], 1056.02)).toBe(false);
  });
});

describe("agencyFeeGap — écart entre la part gardée par l'agence et ses honoraires", () => {
  it("écart normal (arrondis de répartition) : null", () => {
    expect(agencyFeeGap([{ totalTTC: 1200, netTransfer: 1056, feeAmountTTC: 144 }])).toBeNull();
    expect(agencyFeeGap([
      { totalTTC: 580.65, netTransfer: 510.97, feeAmountTTC: 69.67 },
      { totalTTC: 619.35, netTransfer: 545.03, feeAmountTTC: 74.33 },
    ])).toBeNull();
  });
  it("loyer saisi HT comme TTC ou retenue de travaux : écart signalé, en euros", () => {
    expect(agencyFeeGap([{ totalTTC: 1440, netTransfer: 1056, feeAmountTTC: 144 }])).toBe(240);
    expect(agencyFeeGap([{ totalTTC: 1000, netTransfer: 1056, feeAmountTTC: 144 }])).toBe(-200);
  });
});

describe("splitCollectedAmounts — viré au propriétaire et encaissé par l'agence", () => {
  it("sépare les deux parts", () => {
    expect(splitCollectedAmounts([
      { amount: 1056, collectedByAgency: false },
      { amount: 144, collectedByAgency: true },
      { amount: null },
    ])).toEqual({ total: 1200, owner: 1056, agency: 144 });
  });
});

describe("withinOneCent — tolérance d'un centime en centimes entiers", () => {
  it("un centime d'écart toléré, deux refusés, sans erreur de virgule flottante", () => {
    expect(withinOneCent(856, 855.99)).toBe(true);
    expect(withinOneCent(1000.01, 1000)).toBe(true);
    expect(withinOneCent(1000.02, 1000)).toBe(false);
    expect(withinOneCent(855.97, 856)).toBe(false);
  });
});
