import { describe, expect, it } from "vitest";
import { computeRevisionProposal, fixedRateFactor, isLeaseRevisable } from "./rent-revision-proposal";
import {
  simulationStartFromProposal,
  averageAnnualIndexVariation,
  clampSimulationYears,
  computeSmoothingPath,
  simulateRentIndexation,
  type RentSimulationInput,
} from "./rent-simulation";

const d = (y: number, m: number, day: number) => new Date(y, m - 1, day);

function input(overrides: Partial<RentSimulationInput> = {}): RentSimulationInput {
  return {
    regime: "ECHELLE_MOBILE",
    indexType: "ILC",
    startRentHT: 1000,
    lastFixationRentHT: 1000,
    schedule: { startDate: d(2026, 1, 1), revisionDateBasis: "DATE_SIGNATURE", frequencyMonths: 12 },
    firstScheduleIndex: 0,
    frequencyMonths: 12,
    baseQuarter: 2,
    tenantIsSme: false,
    territory: "METROPOLE",
    annualVariationPct: 3,
    years: 3,
    now: d(2026, 12, 8),
    ...overrides,
  };
}

describe("clampSimulationYears", () => {
  it("borne entre 1 et 9", () => {
    expect(clampSimulationYears(0)).toBe(1);
    expect(clampSimulationYears(12)).toBe(9);
    expect(clampSimulationYears(4.4)).toBe(4);
    expect(clampSimulationYears(Number.NaN)).toBe(3);
  });
});

describe("averageAnnualIndexVariation", () => {
  const ilc = [
    { quarter: 2, year: 2022, value: 100 },
    { quarter: 2, year: 2023, value: 104 },
    { quarter: 2, year: 2024, value: 106.08 },
    { quarter: 2, year: 2025, value: 107.1408 },
    { quarter: 3, year: 2025, value: 999 },
  ];
  it("moyenne des 3 dernières variations au trimestre du bail", () => {
    // 4 %, 2 %, 1 % → 2,33 %
    expect(averageAnnualIndexVariation(ilc, 2)).toBe(2.33);
  });
  it("historique incomplet : moyenne sur ce qui existe", () => {
    expect(averageAnnualIndexVariation(ilc.slice(2, 4), 2)).toBe(1);
  });
  it("aucun historique", () => {
    expect(averageAnnualIndexVariation([], 2)).toBeNull();
    expect(averageAnnualIndexVariation([{ quarter: 2, year: 2025, value: 100 }], 2)).toBeNull();
  });
});

describe("simulateRentIndexation", () => {
  it("projection annuelle composée sur N années", () => {
    const r = simulateRentIndexation(input());
    expect(r.steps.map((s) => s.rentAfter)).toEqual([1030, 1060.9, 1092.73]);
    expect(r.finalRentHT).toBe(1092.73);
    expect(r.totalVariationPct).toBe(9.27);
    expect(r.l145_39).toBeNull();
  });

  it("révision triennale : une échéance tous les 3 ans, variation cumulée sur la période", () => {
    const r = simulateRentIndexation(
      input({ regime: "REVISION_TRIENNALE", frequencyMonths: 36, years: 6, annualVariationPct: 2 }),
    );
    expect(r.steps).toHaveLength(2);
    expect(r.steps[0].rentAfter).toBe(1061.21);
  });

  it("alerte L145-39 au franchissement de +25 % depuis la dernière fixation", () => {
    const r = simulateRentIndexation(input({ annualVariationPct: 6, years: 5, lastFixationRentHT: 1000 }));
    // 1060, 1123.6, 1191.02, 1262.48 → franchi à la 4e échéance
    expect(r.l145_39?.date).toEqual(d(2030, 1, 1));
    expect(r.l145_39?.thresholdRentHT).toBe(1250);
    expect(r.steps.filter((s) => s.crossesL145_39)).toHaveLength(1);
  });

  it("pas d'alerte L145-39 hors échelle mobile", () => {
    const r = simulateRentIndexation(input({ regime: "LOI_1989", indexType: "IRL", annualVariationPct: 10, years: 5 }));
    expect(r.l145_39).toBeNull();
  });

  it("plafond légal ILC PME appliqué (bouclier 2022-2024)", () => {
    const r = simulateRentIndexation(
      input({
        tenantIsSme: true,
        annualVariationPct: 6,
        schedule: { startDate: d(2022, 1, 1), revisionDateBasis: "DATE_SIGNATURE", frequencyMonths: 12 },
        now: d(2022, 12, 1),
        years: 1,
      }),
    );
    expect(r.steps[0].legalCap?.pct).toBe(3.5);
    expect(r.steps[0].rentAfter).toBe(1035);
  });

  it("loyer gelé (DPE F/G) : aucune hausse", () => {
    const r = simulateRentIndexation(input({ frozen: true }));
    expect(r.finalRentHT).toBe(1000);
  });

  it("échéances passées : la projection démarre à la prochaine échéance future", () => {
    const r = simulateRentIndexation(
      input({ schedule: { startDate: d(2024, 1, 1), revisionDateBasis: "DATE_SIGNATURE", frequencyMonths: 12 }, years: 1 }),
    );
    expect(r.steps[0].date).toEqual(d(2027, 1, 1));
  });

  it("lissage 10 %/an informatif pour un bail commercial déplafonné", () => {
    const r = simulateRentIndexation(input({ uncappedTargetRentHT: 1300 }));
    expect(r.smoothing).toEqual([
      { year: 1, rentHT: 1100 },
      { year: 2, rentHT: 1210 },
      { year: 3, rentHT: 1300 },
    ]);
    expect(simulateRentIndexation(input({ regime: "LOI_1989", uncappedTargetRentHT: 1300 })).smoothing).toBeNull();
  });
});

describe("computeSmoothingPath", () => {
  it("s'arrête à la valeur cible", () => {
    expect(computeSmoothingPath(1000, 1050)).toEqual([{ year: 1, rentHT: 1050 }]);
    expect(computeSmoothingPath(1000, 900)).toEqual([]);
  });
});

// ── Audit Codex du 16/12/2026 (A193 à A196) ─────────────────────────────────

describe("simulateur aligné sur le moteur de révision (A193 à A196)", () => {
  const NOW = new Date(2026, 11, 16, 10, 0);
  const fixedLease = (overrides: Record<string, unknown> = {}) => ({
    id: "l1",
    leaseType: "COMMERCIAL",
    status: "EN_COURS",
    indexationRegime: "CONTRACTUEL" as const,
    indexType: "POURCENTAGE_FIXE" as const,
    baseIndexValue: null,
    baseIndexQuarter: null,
    currentRentHT: 1000,
    baseRentHT: 1000,
    startDate: d(2025, 1, 1),
    revisionFrequency: 24,
    revisionDateBasis: "DATE_SIGNATURE",
    fixedAnnualIndexationRate: 3,
    ...overrides,
  });

  it("A194 — taux fixe, fréquence 24 mois : simulateur = moteur de révision (1 030 €, taux appliqué par échéance)", () => {
    const lease = fixedLease();
    // Échéance du 01/01/2027 dans la fenêtre de préparation au 16/12/2026.
    const proposal = computeRevisionProposal(lease, { now: NOW, indices: [], revisions: [] });
    expect(proposal.newRentHT).toBe(1030); // résultat du moteur inchangé
    const start = simulationStartFromProposal(lease, proposal);
    const r = simulateRentIndexation(
      input({
        regime: proposal.regime,
        indexType: "POURCENTAGE_FIXE",
        annualVariationPct: 3,
        frequencyMonths: proposal.frequencyMonths,
        ...start,
        now: NOW,
        years: 1,
      }),
    );
    expect(r.steps[0]).toMatchObject({ date: d(2027, 1, 1), rentAfter: proposal.newRentHT });
  });

  it("A194 — règle isolée : par échéance (défaut) ou taux annuel capitalisé", () => {
    expect(fixedRateFactor({ ratePct: 3, revisionCount: 1, frequencyMonths: 24 })).toBeCloseTo(1.03, 10);
    expect(fixedRateFactor({ ratePct: 3, revisionCount: 1, frequencyMonths: 24, mode: "PAR_REVISION" })).toBeCloseTo(1.03, 10);
    expect(Math.round(1000 * fixedRateFactor({ ratePct: 3, revisionCount: 1, frequencyMonths: 24, mode: "PAR_AN" }) * 100) / 100).toBe(1060.9);
  });

  it("A193 — échéance du 01/01/2027 dans la fenêtre de 30 jours : hausses aux dates contractuelles (3 sur 3 ans, 1 092,73 €)", () => {
    const lease = fixedLease({ revisionFrequency: 12, startDate: d(2026, 1, 1) });
    const proposal = computeRevisionProposal(lease, { now: NOW, indices: [], revisions: [] });
    expect(proposal.isDue).toBe(true);
    const r = simulateRentIndexation(
      input({ indexType: "POURCENTAGE_FIXE", regime: proposal.regime, ...simulationStartFromProposal(lease, proposal), now: NOW, years: 3 }),
    );
    expect(r.steps.map((s) => s.date)).toEqual([d(2027, 1, 1), d(2028, 1, 1), d(2029, 1, 1)]);
    expect(r.finalRentHT).toBe(1092.73);
  });

  it("A195 — le 29 février est conservé les années bissextiles (calendrier depuis la date d'origine)", () => {
    const schedule = { startDate: d(2024, 2, 29), revisionDateBasis: "DATE_SIGNATURE", frequencyMonths: 12 };
    const r = simulateRentIndexation(input({ schedule, firstScheduleIndex: 2, now: NOW, years: 3 }));
    expect(r.steps.map((s) => s.date)).toEqual([d(2027, 2, 28), d(2028, 2, 29), d(2029, 2, 28)]);
  });

  it("A193 — échéance passée non préparée : projetée à sa date contractuelle, les suivantes non décalées", () => {
    const schedule = { startDate: d(2025, 10, 1), revisionDateBasis: "DATE_SIGNATURE", frequencyMonths: 12 };
    const r = simulateRentIndexation(input({ schedule, firstScheduleIndex: 0, firstStepDue: true, now: NOW, years: 2 }));
    expect(r.steps.map((s) => s.date)).toEqual([d(2026, 10, 1), d(2027, 10, 1), d(2028, 10, 1)]);
    expect(r.steps[0].overdue).toBe(true);
  });

  it("A194 — mode par bail « par année écoulée » : moteur et simulateur capitalisent tous deux (1 060,90 €)", () => {
    const lease = fixedLease({ fixedRateMode: "PAR_AN" });
    const proposal = computeRevisionProposal(lease, { now: NOW, indices: [], revisions: [] });
    expect(proposal.newRentHT).toBe(1060.9);
    expect(proposal.formula).toContain("^2");
    const r = simulateRentIndexation(
      input({
        regime: proposal.regime,
        indexType: "POURCENTAGE_FIXE",
        fixedRateMode: "PAR_AN",
        frequencyMonths: proposal.frequencyMonths,
        ...simulationStartFromProposal(lease, proposal),
        now: NOW,
        years: 1,
      }),
    );
    expect(r.steps[0].rentAfter).toBe(proposal.newRentHT);
  });

  it("A196 — un bail résilié n'est pas révisable (motif LEASE_INACTIVE)", () => {
    expect(isLeaseRevisable("RESILIE")).toBe(false);
    expect(isLeaseRevisable("EN_COURS")).toBe(true);
    const proposal = computeRevisionProposal(fixedLease({ status: "RESILIE" }), { now: NOW, indices: [], revisions: [] });
    expect(proposal.blockReason?.code).toBe("LEASE_INACTIVE");
  });
});
