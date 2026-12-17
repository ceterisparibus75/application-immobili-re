import { describe, it, expect } from "vitest";
import { agencyRetainedAmount, findReportPaymentGroup, reportPaymentGroupKey } from "./agency-payment";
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
