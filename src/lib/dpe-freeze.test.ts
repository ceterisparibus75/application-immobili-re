/**
 * Gel DPE (art. 17-1, III et 25-9 de la loi n° 89-462 ; art. 159, IV de la loi
 * n° 2021-1104) : date du contrat en cours — relecture adverse du 16/12/2026.
 */
import { describe, expect, it } from "vitest";
import { dpeFreezeStartDate, isDpeFreezeApplicable, isDpeFreezeOverseas } from "./rent-revision-proposal";

const d = (y: number, m: number, day: number) => new Date(y, m - 1, day);
const base = { regime: "LOI_1989" as const, leaseType: "HABITATION", dpeClass: "F", postalCode: "75011", naturalPersonLessor: true };

describe("dpeFreezeStartDate", () => {
  it("bail conclu après le 24/08/2022 : gel dès sa conclusion", () => {
    expect(dpeFreezeStartDate({ ...base, startDate: d(2023, 5, 1), endDate: d(2026, 5, 1), durationMonths: 36 })).toEqual(d(2023, 5, 1));
  });

  it("bail vide de 3 ans de 2018 : reconduit le 01/01/2021 puis le 01/01/2024 → gel au 01/01/2024", () => {
    expect(dpeFreezeStartDate({ ...base, startDate: d(2018, 1, 1), endDate: d(2021, 1, 1), durationMonths: 36 })).toEqual(d(2024, 1, 1));
  });

  it("bail de 6 ans du 01/03/2021 : gel seulement à la reconduction du 01/03/2027", () => {
    const lease = { ...base, startDate: d(2021, 3, 1), endDate: d(2027, 3, 1), durationMonths: 72 };
    expect(dpeFreezeStartDate(lease)).toEqual(d(2027, 3, 1));
    expect(isDpeFreezeApplicable(lease, d(2026, 12, 16))).toBe(false);
    expect(isDpeFreezeApplicable(lease, d(2027, 3, 1))).toBe(true);
  });

  it("renouvellement enregistré : nouveau contrat", () => {
    expect(
      dpeFreezeStartDate({ ...base, startDate: d(2017, 1, 1), endDate: d(2029, 1, 1), durationMonths: 72, renewalDates: [d(2023, 1, 1)] }),
    ).toEqual(d(2023, 1, 1));
  });

  it("meublé : reconduction d'un an (art. 25-7, convention de lease-term.ts)", () => {
    expect(
      dpeFreezeStartDate({ ...base, leaseType: "MEUBLE", startDate: d(2021, 6, 1), endDate: d(2022, 6, 1), durationMonths: 12 }),
    ).toEqual(d(2023, 6, 1));
  });

  it("bail étudiant de 9 mois conclu en 2022 : jamais reconduit, jamais gelé", () => {
    expect(
      dpeFreezeStartDate({ ...base, leaseType: "ETUDIANT", startDate: d(2022, 1, 1), endDate: d(2022, 10, 1), durationMonths: 9 }),
    ).toBeNull();
  });

  it("outre-mer : contrats conclus, renouvelés ou reconduits APRÈS le 01/07/2024", () => {
    const dom = { ...base, postalCode: "97200", endDate: d(2030, 1, 1), durationMonths: 72 };
    expect(dpeFreezeStartDate({ ...dom, startDate: d(2024, 7, 1) })).toEqual(d(2030, 1, 1));
    expect(dpeFreezeStartDate({ ...dom, startDate: d(2024, 7, 2) })).toEqual(d(2024, 7, 2));
    expect(isDpeFreezeOverseas("97600")).toBe(true);
    expect(isDpeFreezeOverseas("97500")).toBe(false); // Saint-Pierre-et-Miquelon : hors des cinq départements cités
    expect(isDpeFreezeOverseas("75011")).toBe(false);
  });

  it("hors loi de 1989 ou classe autre que F / G : jamais", () => {
    const lease = { ...base, startDate: d(2024, 1, 1), endDate: d(2027, 1, 1), durationMonths: 36 };
    expect(dpeFreezeStartDate({ ...lease, regime: "ECHELLE_MOBILE" })).toBeNull();
    expect(dpeFreezeStartDate({ ...lease, dpeClass: "E" })).toBeNull();
  });

  it("fin de contrat inconnue : seuil appliqué à la seule date de révision (comportement antérieur)", () => {
    expect(dpeFreezeStartDate({ ...base, startDate: d(2019, 1, 1) })).toEqual(d(2022, 8, 24));
  });
});
