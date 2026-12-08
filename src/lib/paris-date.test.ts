// M3 : dates métier de l'indexation en Europe/Paris, prouvées avec un processus en UTC
// (configuration de production) et des instants stockés à minuit Paris.
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const previousTz = process.env.TZ;
process.env.TZ = "UTC";

import {
  addParisDays,
  compareParisDays,
  formatDateFr,
  getParisDateParts,
  parisDaysBetween,
  parisToday,
  toParisDay,
  toParisDayKey,
} from "./paris-date";
import { computeRevisionProposal, getApplicableIndexYear, getScheduleDate } from "./rent-revision-proposal";
import { getEstimatedReleaseDate, isIndexReleasedAt } from "./insee-release";
import { computeRentForPeriod, computeRevisionProrata, resolveRentFromRevisions } from "./rent-period";
import { computeIndexationGap } from "./indexation-tracking";

/** 01/01/2026 00:00 à Paris (UTC+1). */
const PARIS_NEW_YEAR_2026 = new Date("2025-12-31T23:00:00Z");

beforeAll(() => {
  process.env.TZ = "UTC";
});
afterAll(() => {
  process.env.TZ = previousTz;
});

describe("processus en UTC", () => {
  it("le fuseau du test est bien UTC", () => {
    expect(new Date(2026, 0, 1).getTimezoneOffset()).toBe(0);
    // Sans paris-date, l'instant est lu comme le 31/12/2025.
    expect(PARIS_NEW_YEAR_2026.getDate()).toBe(31);
  });
});

describe("paris-date", () => {
  it("toParisDay ramène un minuit Paris (hiver) au bon jour", () => {
    const day = toParisDay(PARIS_NEW_YEAR_2026);
    expect([day.getFullYear(), day.getMonth(), day.getDate()]).toEqual([2026, 0, 1]);
    expect(getParisDateParts(PARIS_NEW_YEAR_2026)).toEqual({ year: 2026, month: 1, day: 1 });
  });

  it("toParisDay ramène un minuit Paris (été, UTC+2) au bon jour", () => {
    const day = toParisDay(new Date("2026-06-30T22:00:00Z"));
    expect([day.getFullYear(), day.getMonth(), day.getDate()]).toEqual([2026, 6, 1]);
  });

  it("toParisDay est idempotent", () => {
    const day = toParisDay(PARIS_NEW_YEAR_2026);
    expect(toParisDay(day).getTime()).toBe(day.getTime());
  });

  it("parisToday : 23h30 UTC le 31/12 est déjà le 1er janvier à Paris", () => {
    const today = parisToday(new Date("2025-12-31T23:30:00Z"));
    expect(today.getDate()).toBe(1);
    expect(today.getMonth()).toBe(0);
  });

  it("formatDateFr affiche le jour parisien", () => {
    expect(formatDateFr(PARIS_NEW_YEAR_2026)).toBe("01/01/2026");
    expect(PARIS_NEW_YEAR_2026.toLocaleDateString("fr-FR", { timeZone: "UTC" })).toBe("31/12/2025");
    expect(formatDateFr(toParisDay(PARIS_NEW_YEAR_2026))).toBe("01/01/2026");
  });

  it("clés, écarts et ajouts de jours calendaires (changement d'heure compris)", () => {
    expect(toParisDayKey(PARIS_NEW_YEAR_2026)).toBe("2026-01-01");
    expect(parisDaysBetween(new Date("2026-03-28T23:00:00Z"), new Date("2026-03-29T22:00:00Z"))).toBe(1);
    expect(parisDaysBetween(PARIS_NEW_YEAR_2026, new Date("2026-01-30T23:00:00Z"))).toBe(30);
    expect(addParisDays(toParisDay(PARIS_NEW_YEAR_2026), 30).getDate()).toBe(31);
    expect(compareParisDays(PARIS_NEW_YEAR_2026, new Date("2026-01-01T12:00:00Z"))).toBe(0);
    expect(compareParisDays(new Date("2025-12-31T22:59:00Z"), PARIS_NEW_YEAR_2026)).toBe(-1);
  });
});

describe("révision : échéances en jours Paris", () => {
  const lease = {
    id: "l1",
    leaseType: "COMMERCIAL_369",
    status: "EN_COURS",
    indexationRegime: "ECHELLE_MOBILE" as const,
    indexType: "POURCENTAGE_FIXE" as const,
    baseIndexValue: null,
    baseIndexQuarter: null,
    currentRentHT: 1000,
    // Bail signé le 01/01/2025, stocké à minuit Paris.
    startDate: new Date("2024-12-31T23:00:00Z"),
    revisionFrequency: 12,
    revisionDateBasis: "DATE_SIGNATURE",
    fixedAnnualIndexationRate: 2,
  };

  it("l'échéance anniversaire est le 01/01/2026 et non le 31/12/2025", () => {
    const first = getScheduleDate({ startDate: lease.startDate, frequencyMonths: 12 }, 0);
    expect(formatDateFr(first)).toBe("01/01/2026");
    expect(first.getDate()).toBe(1);
  });

  it("le 01/01/2026 à 00h00 Paris (31/12 23h UTC), l'échéance du jour est due", () => {
    const p = computeRevisionProposal(lease, { now: PARIS_NEW_YEAR_2026, horizonDays: 0, indices: [], revisions: [] });
    expect(p.isDue).toBe(true);
    expect(formatDateFr(p.scheduledDate as Date)).toBe("01/01/2026");
    expect(p.newRentHT).toBe(1020);
  });

  it("la veille (31/12 22h59 UTC = 23h59 Paris), elle n'est pas encore due et le message cite le 01/01/2026", () => {
    const p = computeRevisionProposal(lease, {
      now: new Date("2025-12-31T22:59:00Z"),
      horizonDays: 0,
      indices: [],
      revisions: [],
    });
    expect(p.isDue).toBe(false);
    expect(p.blockReason?.code).toBe("NOT_DUE");
    expect(p.blockReason?.message).toContain("01/01/2026");
  });

  it("parution forfaitaire de l'IRL T2 (20/07) appréciée en jour Paris", () => {
    // 20/07/2025 00h00 Paris = 19/07 22h00 UTC.
    const parisMidnight = new Date("2025-07-19T22:00:00Z");
    expect(getApplicableIndexYear("IRL", 2, parisMidnight)).toBe(2025);
    expect(getApplicableIndexYear("IRL", 2, new Date("2025-07-18T22:00:00Z"))).toBe(2024);
    expect(isIndexReleasedAt({ indexType: "IRL", quarter: 2, year: 2025 }, parisMidnight)).toBe(true);
    expect(formatDateFr(getEstimatedReleaseDate("IRL", 2025, 2))).toBe("20/07/2025");
  });

  it("parution forfaitaire après le passage à l'heure d'hiver : jour exact", () => {
    // T3 : 30/09 + 80 j = 19/12.
    expect(formatDateFr(getEstimatedReleaseDate("ILC", 2025, 3))).toBe("19/12/2025");
  });
});

describe("loyer par période : jours Paris", () => {
  it("révision à effet au 01/01 (stockée à minuit UTC) appliquée à une période au 01/01 stockée à minuit Paris", () => {
    const revisions = [{ effectiveDate: new Date("2026-01-01T00:00:00Z"), previousRentHT: 1000, newRentHT: 1050 }];
    expect(resolveRentFromRevisions(1050, revisions, PARIS_NEW_YEAR_2026)).toBe(1050);
    expect(resolveRentFromRevisions(1050, revisions, new Date("2025-12-30T23:00:00Z"))).toBe(1000);
  });

  it("palier débutant le 01/01 Paris appliqué à janvier", () => {
    const steps = [{ startDate: PARIS_NEW_YEAR_2026, endDate: null, rentHT: 900 }];
    const rent = computeRentForPeriod(new Date(2020, 0, 1), 1000, null, 0, steps, null, new Date(2026, 0, 1));
    expect(rent).toBe(900);
  });

  it("prorata de révision : jours comptés en calendrier parisien et libellé exact", () => {
    const result = computeRevisionProrata(
      [{ effectiveDate: new Date("2026-01-14T23:00:00Z"), previousRentHT: 3100, newRentHT: 3410 }],
      PARIS_NEW_YEAR_2026,
      new Date("2026-01-30T23:00:00Z"),
      0,
      "Lot 1",
      "janvier 2026",
    );
    expect(result).not.toBeNull();
    expect(result?.lines[0].label).toContain("14/31 j.");
    expect(result?.lines[1].label).toContain("révisé au 15/01/2026");
    expect(result?.lines[1].label).toContain("17/31 j.");
    expect(result?.rentHT).toBe(1400 + 1870);
  });
});

describe("écarts d'indexation : avenant daté à minuit Paris", () => {
  it("l'avenant du 01/01/2026 est libellé au bon jour", () => {
    const gap = computeIndexationGap({
      regime: "ECHELLE_MOBILE",
      indexType: "POURCENTAGE_FIXE",
      baseRentHT: 1000,
      currentRentHT: 1200,
      initialIndexValue: null,
      initialIndexQuarter: null,
      fixedAnnualIndexationRate: 2,
      paymentFrequency: "MENSUEL",
      schedule: { startDate: new Date("2019-12-31T23:00:00Z"), frequencyMonths: 12 },
      amendments: [{ effectiveDate: PARIS_NEW_YEAR_2026, newRentHT: 1200, amendmentNumber: 1 }],
      indices: [],
      proposal: { isDue: false, newRentHT: null, blockReason: null, pendingRevision: null },
      now: PARIS_NEW_YEAR_2026,
    });
    expect(gap.rebasedOn).toBe("Avenant n° 1 du 01/01/2026");
    expect(gap.theoreticalRentHT).toBe(1200);
  });
});
