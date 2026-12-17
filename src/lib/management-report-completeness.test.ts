import { describe, it, expect } from "vitest";
import {
  managementReportBlockingReason,
  missingManagementReportFields,
  parseReportAmount,
  parseReportDate,
  withManualFields,
} from "./management-report-completeness";

const complete = {
  periodStart: "2025-01-01",
  periodEnd: "2025-01-31",
  grossRent: 1200,
  feeAmountHT: 120,
  feeAmountTTC: 144,
  netTransfer: 1056,
};

describe("parseReportDate", () => {
  it("lit une date AAAA-MM-JJ à minuit UTC", () => {
    expect(parseReportDate("2025-01-31")).toEqual(new Date("2025-01-31T00:00:00.000Z"));
    expect(parseReportDate("2025-01-31T10:00:00Z")).toEqual(new Date("2025-01-31T00:00:00.000Z"));
  });
  it("traite une date absente, illisible ou inexistante comme inconnue", () => {
    expect(parseReportDate(null)).toBeNull();
    expect(parseReportDate("janvier 2025")).toBeNull();
    expect(parseReportDate("2025-02-30")).toBeNull();
    expect(parseReportDate(20250101)).toBeNull();
  });
});

describe("parseReportAmount", () => {
  it("garde 0 explicite et rejette l'absence", () => {
    expect(parseReportAmount(0)).toBe(0);
    expect(parseReportAmount(null)).toBeNull();
    expect(parseReportAmount("1200")).toBeNull();
    expect(parseReportAmount(Number.NaN)).toBeNull();
  });
});

describe("missingManagementReportFields", () => {
  it("aucun champ inconnu pour un compte rendu saisi à la main", () => {
    expect(missingManagementReportFields({ aiAnalyzed: false, aiRawResponse: null })).toEqual([]);
  });
  it("liste les champs non lus, dans l'ordre", () => {
    expect(
      missingManagementReportFields({
        aiAnalyzed: true,
        aiRawResponse: { ...complete, periodEnd: null, netTransfer: null, periodStart: "janvier" },
      })
    ).toEqual(["periodStart", "periodEnd", "netTransfer"]);
  });
  it("un champ saisi par l'utilisateur n'est plus inconnu", () => {
    const raw = withManualFields({ ...complete, netTransfer: null }, ["netTransfer"]);
    expect(missingManagementReportFields({ aiAnalyzed: true, aiRawResponse: raw })).toEqual([]);
    expect(withManualFields(raw, ["periodStart", "netTransfer"]).champsSaisis).toEqual(["netTransfer", "periodStart"]);
  });
});

describe("managementReportBlockingReason", () => {
  const base = {
    aiAnalyzed: true,
    aiRawResponse: complete,
    periodStart: new Date("2025-01-01"),
    periodEnd: new Date("2025-01-31"),
    netTransfer: 1056,
  };
  it("aucun motif pour un compte rendu complet", () => {
    expect(managementReportBlockingReason(base)).toBeNull();
  });
  it("nomme les champs à compléter", () => {
    expect(managementReportBlockingReason({ ...base, aiRawResponse: { ...complete, grossRent: null } })).toMatch(
      /Loyer brut/
    );
  });
  it("refuse des dates inversées et un virement nul ou négatif", () => {
    expect(managementReportBlockingReason({ ...base, periodEnd: new Date("2024-12-31") })).toMatch(/précède/);
    expect(managementReportBlockingReason({ ...base, netTransfer: 0 })).toMatch(/nul ou négatif/);
    expect(managementReportBlockingReason({ ...base, netTransfer: -5 })).toMatch(/nul ou négatif/);
  });
});
