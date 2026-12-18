/// @vitest-environment node
import { describe, expect, it } from "vitest";
import { parseSimulationAmount, parseSimulationPercent } from "./rent-simulation-input";
import { exceedsL145_39Threshold, isDpeFreezeApplicable } from "./rent-revision-proposal";
import { annualizedFixedRatePct } from "./rent-simulation";

describe("parseSimulationPercent (A442)", () => {
  it.each([
    ["4,5", 4.5],
    ["4.5", 4.5],
    ["4,5 %", 4.5],
    ["4,5 %", 4.5],
    ["+4,5%", 4.5],
    ["-1,2 %", -1.2],
    ["−1,2", -1.2],
    [",5", 0.5],
    ["3", 3],
    ["0", 0],
  ])("« %s » → %s", (raw, value) => {
    expect(parseSimulationPercent(raw)).toEqual({ status: "ok", value });
  });

  it("champ vide → valeur par défaut voulue", () => {
    expect(parseSimulationPercent("")).toEqual({ status: "empty" });
    expect(parseSimulationPercent("  ")).toEqual({ status: "empty" });
  });

  it.each(["quatre", "4,5,1", "4 % %", "1 000", "4,12345", "%", "4a"])("« %s » illisible, jamais nul", (raw) => {
    const r = parseSimulationPercent(raw);
    expect(r.status).toBe("invalid");
    if (r.status === "invalid") expect(r.message).toContain("illisible");
  });
});

describe("parseSimulationAmount (A442)", () => {
  it.each([
    ["1 500,00", 1500],
    ["1 500,00", 1500],
    ["1 500,00 €", 1500],
    ["1500,00", 1500],
    ["1500.5", 1500.5],
    ["1 500", 1500],
  ])("« %s » → %s", (raw, value) => {
    expect(parseSimulationAmount(raw)).toEqual({ status: "ok", value });
  });

  it("vide → aucune valeur cible ; illisible ou nul → message", () => {
    expect(parseSimulationAmount("")).toEqual({ status: "empty" });
    expect(parseSimulationAmount("abc").status).toBe("invalid");
    expect(parseSimulationAmount("1.500").status).toBe("invalid"); // ambigu
    expect(parseSimulationAmount("0").status).toBe("invalid");
    expect(parseSimulationAmount("-100").status).toBe("invalid");
  });
});

describe("exceedsL145_39Threshold (A443)", () => {
  it("frontière : seuil exact 1 250,0375 € (fixation 1 000,03 €)", () => {
    expect(exceedsL145_39Threshold(1250.04, 1000.03)).toBe(true);
    expect(exceedsL145_39Threshold(1250.03, 1000.03)).toBe(false);
  });
  it("égalité stricte à +25 % : pas de dépassement, sans bruit de virgule flottante", () => {
    expect(exceedsL145_39Threshold(1250, 1000)).toBe(false);
    expect(exceedsL145_39Threshold(1250.05, 1000.04)).toBe(false);
    expect(exceedsL145_39Threshold(1250.01, 1000)).toBe(true);
  });
  it("sans fixation connue : jamais", () => {
    expect(exceedsL145_39Threshold(5000, null)).toBe(false);
    expect(exceedsL145_39Threshold(5000, 0)).toBe(false);
  });
});

describe("isDpeFreezeApplicable (A440, contrat en cours)", () => {
  const base = { regime: "LOI_1989" as const, leaseType: "HABITATION", dpeClass: "F", postalCode: "75011" };
  const lease2024 = { ...base, startDate: new Date(2024, 0, 1), endDate: new Date(2027, 0, 1), durationMonths: 36 };
  it("classe, régime et date d'effet", () => {
    expect(isDpeFreezeApplicable(lease2024, new Date(2027, 0, 1))).toBe(true);
    expect(isDpeFreezeApplicable({ ...lease2024, dpeClass: "g" }, new Date(2027, 0, 1))).toBe(true);
    expect(isDpeFreezeApplicable({ ...lease2024, dpeClass: "E" }, new Date(2027, 0, 1))).toBe(false);
    expect(isDpeFreezeApplicable({ ...lease2024, regime: "ECHELLE_MOBILE" }, new Date(2027, 0, 1))).toBe(false);
    expect(isDpeFreezeApplicable({ ...lease2024, dpeClass: null }, new Date(2027, 0, 1))).toBe(false);
    expect(isDpeFreezeApplicable(lease2024, null)).toBe(false);
  });
});

describe("annualizedFixedRatePct (A441)", () => {
  it("par révision tous les 24 mois → équivalent annuel ; par an → le taux", () => {
    expect(annualizedFixedRatePct(3, 24, "PAR_REVISION")).toBe(1.49);
    expect(annualizedFixedRatePct(3, 12, "PAR_REVISION")).toBe(3);
    expect(annualizedFixedRatePct(3, 24, "PAR_AN")).toBe(3);
  });
});
