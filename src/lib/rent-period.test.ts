import { describe, it, expect } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import {
  resolveRentFromRevisions,
  computeRentForPeriod,
  computeRevisionProrata,
  buildRevisionProrataLines,
  computePeriodOccupancy,
  computeProratedPeriodRent,
  firstPaidDay,
  leaseOccupancyEnd,
  proratedProvisionHT,
} from "./rent-period";

const LEASE_START = new Date(2020, 0, 1);

describe("resolveRentFromRevisions", () => {
  it("retourne currentRentHT sans révision", () => {
    expect(resolveRentFromRevisions(1000, [], new Date(2026, 0, 1))).toBe(1000);
    expect(resolveRentFromRevisions(1000, null, new Date(2026, 0, 1))).toBe(1000);
  });

  it("révision validée en avance : la période antérieure à l'effet garde l'ancien loyer", () => {
    // Révision effet 01/01/2027 validée en décembre 2026 → currentRentHT = 1050
    const revisions = [{ effectiveDate: new Date(2027, 0, 1), previousRentHT: 1000, newRentHT: 1050 }];
    expect(resolveRentFromRevisions(1050, revisions, new Date(2026, 11, 1))).toBe(1000);
    expect(resolveRentFromRevisions(1050, revisions, new Date(2027, 0, 1))).toBe(1050);
    expect(resolveRentFromRevisions(1050, revisions, new Date(2027, 1, 1))).toBe(1050);
  });

  it("remonte la chaîne de plusieurs révisions, dans n'importe quel ordre", () => {
    const revisions = [
      { effectiveDate: new Date(2026, 0, 1), previousRentHT: 1100, newRentHT: 1150 },
      { effectiveDate: new Date(2024, 0, 1), previousRentHT: 1000, newRentHT: 1050 },
      { effectiveDate: new Date(2025, 0, 1), previousRentHT: 1050, newRentHT: 1100 },
    ];
    expect(resolveRentFromRevisions(1150, revisions, new Date(2023, 5, 1))).toBe(1000);
    expect(resolveRentFromRevisions(1150, revisions, new Date(2024, 5, 1))).toBe(1050);
    expect(resolveRentFromRevisions(1150, revisions, new Date(2025, 5, 1))).toBe(1100);
    expect(resolveRentFromRevisions(1150, revisions, new Date(2026, 5, 1))).toBe(1150);
  });
});

describe("computeRentForPeriod — date de période", () => {
  const advance = [{ effectiveDate: new Date(2027, 0, 1), previousRentHT: 1000, newRentHT: 1050 }];

  it("décembre facturé à l'ancien loyer malgré une révision au 01/01 déjà validée", () => {
    const rent = computeRentForPeriod(LEASE_START, 1050, null, 0, [], null, new Date(2026, 11, 1), advance);
    expect(rent).toBe(1000);
  });

  it("janvier facturé au nouveau loyer", () => {
    const rent = computeRentForPeriod(LEASE_START, 1050, null, 0, [], null, new Date(2027, 0, 1), advance);
    expect(rent).toBe(1050);
  });

  it("sans révisions passées, comportement inchangé (currentRentHT)", () => {
    expect(computeRentForPeriod(LEASE_START, 800, null, 0, undefined, null, new Date(2026, 0, 1))).toBe(800);
  });

  it("les paliers datés restent prioritaires sur la chaîne des révisions", () => {
    const steps = [{ startDate: new Date(2020, 0, 1), endDate: null, rentHT: 900 }];
    const rent = computeRentForPeriod(LEASE_START, 1050, null, 0, steps, null, new Date(2026, 11, 1), advance);
    expect(rent).toBe(900);
  });

  it("parcourt les paliers par startDate, pas par position", () => {
    // Ordre de position incohérent : le palier futur est listé en premier,
    // le palier ouvert 2020 (sans fin) en dernier.
    const steps = [
      { startDate: new Date(2027, 0, 1), endDate: null, rentHT: 1300 },
      { startDate: new Date(2020, 0, 1), endDate: null, rentHT: 900 },
    ];
    expect(computeRentForPeriod(LEASE_START, 900, null, 0, steps, null, new Date(2026, 5, 1))).toBe(900);
    expect(computeRentForPeriod(LEASE_START, 900, null, 0, steps, null, new Date(2027, 5, 1))).toBe(1300);
  });

  it("fallback sur la chaîne des révisions quand aucun palier ne couvre la période", () => {
    const steps = [{ startDate: new Date(2020, 0, 1), endDate: new Date(2020, 11, 31), rentHT: 500 }];
    const rent = computeRentForPeriod(LEASE_START, 1050, null, 0, steps, null, new Date(2026, 11, 1), advance);
    expect(rent).toBe(1000);
  });

  it("supporte l'ancien format progressiveRent { steps: [{ fromMonth }] }", () => {
    const start = new Date(2026, 0, 1);
    const legacy = { steps: [{ fromMonth: 0, rentHT: 500 }, { fromMonth: 6, rentHT: 700 }] };
    expect(computeRentForPeriod(start, 900, legacy, 0, [], null, new Date(2026, 2, 1))).toBe(500);
    expect(computeRentForPeriod(start, 900, legacy, 0, [], null, new Date(2026, 7, 1))).toBe(700);
  });

  it("franchise toujours prioritaire", () => {
    const start = new Date(2026, 10, 1);
    expect(computeRentForPeriod(start, 1050, null, 2, [], null, new Date(2026, 11, 1), advance)).toBe(0);
  });
});

describe("computeRevisionProrata", () => {
  it("ventile une révision qui prend effet dans la période", () => {
    const revisions = [{ effectiveDate: new Date(2025, 0, 16), previousRentHT: 1000, newRentHT: 1200 }];
    const r = computeRevisionProrata(revisions, new Date(2025, 0, 1), new Date(2025, 0, 31), 20, "Lot A", "janvier 2025");
    expect(r).not.toBeNull();
    expect(r!.lines).toHaveLength(2);
    // 15 jours avant, 16 jours après
    expect(r!.lines[0].totalHT).toBeCloseTo(1000 * 15 / 31, 2);
    expect(r!.lines[1].totalHT).toBeCloseTo(1200 * 16 / 31, 2);
    expect(r!.lines[0].label).toBe("Loyer Lot A — janvier 2025 (avant révision, 15/31 j.)");
    expect(r!.lines[1].totalTTC).toBeCloseTo(r!.lines[1].totalHT * 1.2, 2);
  });

  it("ignore les révisions hors période et celles prenant effet au 1er jour", () => {
    const revisions = [
      { effectiveDate: new Date(2025, 0, 1), previousRentHT: 900, newRentHT: 1000 },
      { effectiveDate: new Date(2025, 2, 1), previousRentHT: 1000, newRentHT: 1100 },
    ];
    expect(computeRevisionProrata(revisions, new Date(2025, 0, 1), new Date(2025, 0, 31), 0, "Lot", "janv.")).toBeNull();
    expect(computeRevisionProrata([], new Date(2025, 0, 1), new Date(2025, 0, 31), 0, "Lot", "janv.")).toBeNull();
  });

  it("dans une chaîne, utilise la révision de la période (pas la dernière)", () => {
    // Révision du 15/03 (dans le trimestre) puis révision future du 15/03 N+1,
    // currentRentHT vaut déjà 1200 : la ventilation reste 1000 → 1100.
    const revisions = [
      { effectiveDate: new Date(2026, 2, 15), previousRentHT: 1100, newRentHT: 1200 },
      { effectiveDate: new Date(2025, 2, 15), previousRentHT: 1000, newRentHT: 1100 },
    ];
    const periodStart = new Date(2025, 0, 1);
    const periodEnd = new Date(2025, 2, 31);
    const r = computeRevisionProrata(revisions, periodStart, periodEnd, 0, "Lot", "T1", "-");
    expect(r).not.toBeNull();
    expect(r!.lines[0].unitPrice).toBeCloseTo(1000 * 73 / 90, 2);
    expect(r!.lines[1].unitPrice).toBeCloseTo(1100 * 17 / 90, 2);
    expect(r!.lines[0].label).toContain("Loyer Lot - T1");
    // Et le loyer de base de la période (hors prorata) est l'ancien loyer
    expect(computeRentForPeriod(LEASE_START, 1200, null, 0, [], null, periodStart, revisions)).toBe(1000);
  });
});

describe("buildRevisionProrataLines", () => {
  it("interroge uniquement les révisions validées de la période", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue({
      effectiveDate: new Date(2025, 0, 16),
      previousRentHT: 1000,
      newRentHT: 1200,
    } as never);
    const r = await buildRevisionProrataLines("lease-1", new Date(2025, 0, 1), new Date(2025, 0, 31), 0, "Lot", "janv.");
    expect(r?.rentHT).toBeCloseTo(1000 * 15 / 31 + 1200 * 16 / 31, 1);
    expect(prismaMock.rentRevision.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ leaseId: "lease-1", isValidated: true }),
      }),
    );
  });
});

// ─── B6 : prorata d'entrée / de sortie pour toutes les périodicités ──────────

function proratedLease(overrides: Record<string, unknown> = {}) {
  return {
    startDate: new Date(2020, 0, 1),
    entryDate: null,
    endDate: new Date(2029, 0, 1),
    exitDate: null,
    status: "EN_COURS",
    currentRentHT: 3000,
    progressiveRent: null,
    rentFreeMonths: 0,
    rentSteps: [],
    rentRevisions: [],
    ...overrides,
  };
}

describe("computeProratedPeriodRent — entrée en cours de période", () => {
  it("trimestriel 3 000 € entré le 15/02/2026 : T1 = 45/90 j. → 1 500 € (et non 0 €)", () => {
    // T1 2026 : 31 + 28 + 31 = 90 j. ; occupé du 15/02 au 31/03 : 14 + 31 = 45 j.
    // 3 000 × 45 / 90 = 1 500 €
    const r = computeProratedPeriodRent({
      periodStart: new Date(2026, 0, 1),
      periodEnd: new Date(2026, 2, 31),
      lease: proratedLease({ startDate: new Date(2026, 1, 15), endDate: new Date(2035, 1, 14) }),
    });
    expect(r.occupancy.occupiedDays).toBe(45);
    expect(r.occupancy.totalDays).toBe(90);
    expect(r.rentHT).toBe(1500);
    expect(r.prorataLabel).toBe(" (prorata 45/90 j.)");
    // Provision 100 €/mois × 3 = 300 € × 45/90 = 150 € (même prorata que le loyer)
    expect(proratedProvisionHT(100, 3, r.occupancy)).toBe(150);
  });

  it("mensuel 800 € entré le 15/03/2026 : 17/31 j. → 438,71 €", () => {
    // Mars : 31 j. ; occupé du 15 au 31 = 17 j. ; 800 × 17 / 31 = 438,709… → 438,71
    const r = computeProratedPeriodRent({
      periodStart: new Date(2026, 2, 1),
      periodEnd: new Date(2026, 2, 31),
      lease: proratedLease({ startDate: new Date(2026, 2, 15), currentRentHT: 800 }),
    });
    expect(r.rentHT).toBe(438.71);
    // Provision 100 € × 17/31 = 54,838… → 54,84
    expect(proratedProvisionHT(100, 1, r.occupancy)).toBe(54.84);
  });

  it("la date d'entrée dans les lieux prime sur la date d'effet", () => {
    // Bail signé le 01/03, entrée le 16/03 : 16/31 j. ; 800 × 16 / 31 = 412,903… → 412,90
    const r = computeProratedPeriodRent({
      periodStart: new Date(2026, 2, 1),
      periodEnd: new Date(2026, 2, 31),
      lease: proratedLease({ startDate: new Date(2026, 2, 1), entryDate: new Date(2026, 2, 16), currentRentHT: 800 }),
    });
    expect(r.rentHT).toBe(412.9);
  });

  it("semestriel 6 000 € entré le 01/03/2026 : S1 = 122/181 j. → 4 044,20 €", () => {
    // S1 2026 : 31+28+31+30+31+30 = 181 j. ; occupé 01/03–30/06 : 31+30+31+30 = 122 j.
    // 6 000 × 122 / 181 = 4 044,198… → 4 044,20
    const r = computeProratedPeriodRent({
      periodStart: new Date(2026, 0, 1),
      periodEnd: new Date(2026, 5, 30),
      lease: proratedLease({ startDate: new Date(2026, 2, 1), currentRentHT: 6000 }),
    });
    expect(r.rentHT).toBe(4044.2);
  });

  it("annuel 12 000 € entré le 01/07/2026 : 184/365 j. → 6 049,32 €", () => {
    // 2026 : 365 j. ; occupé 01/07–31/12 : 31+31+30+31+30+31 = 184 j.
    // 12 000 × 184 / 365 = 6 049,315… → 6 049,32
    const r = computeProratedPeriodRent({
      periodStart: new Date(2026, 0, 1),
      periodEnd: new Date(2026, 11, 31),
      lease: proratedLease({ startDate: new Date(2026, 6, 1), currentRentHT: 12000 }),
    });
    expect(r.rentHT).toBe(6049.32);
    // Provision 50 €/mois × 12 = 600 € × 184/365 = 302,465… → 302,47
    expect(proratedProvisionHT(50, 12, r.occupancy)).toBe(302.47);
  });

  it("période entièrement antérieure à l'entrée : rien n'est dû, ni loyer ni provision", () => {
    const r = computeProratedPeriodRent({
      periodStart: new Date(2026, 0, 1),
      periodEnd: new Date(2026, 0, 31),
      lease: proratedLease({ startDate: new Date(2026, 1, 15) }),
    });
    expect(r.rentHT).toBe(0);
    expect(proratedProvisionHT(100, 1, r.occupancy)).toBe(0);
  });
});

describe("computeProratedPeriodRent — sortie en cours de période", () => {
  it("mensuel : sortie effective le 10/04/2026 → 10/30 j. → 266,67 €", () => {
    // Avril : 30 j. ; 800 × 10 / 30 = 266,666… → 266,67
    const r = computeProratedPeriodRent({
      periodStart: new Date(2026, 3, 1),
      periodEnd: new Date(2026, 3, 30),
      lease: proratedLease({ currentRentHT: 800, exitDate: new Date(2026, 3, 10) }),
    });
    expect(r.rentHT).toBe(266.67);
    expect(r.prorataLabel).toBe(" (prorata 10/30 j.)");
  });

  it("trimestriel : sortie le 15/05/2026 → T2 = 45/91 j. → 1 483,52 €", () => {
    // T2 : 30 + 31 + 30 = 91 j. ; occupé 01/04–15/05 : 30 + 15 = 45 j.
    // 3 000 × 45 / 91 = 1 483,516… → 1 483,52 ; provision 300 × 45/91 = 148,35
    const r = computeProratedPeriodRent({
      periodStart: new Date(2026, 3, 1),
      periodEnd: new Date(2026, 5, 30),
      lease: proratedLease({ exitDate: new Date(2026, 4, 15) }),
    });
    expect(r.rentHT).toBe(1483.52);
    expect(proratedProvisionHT(100, 3, r.occupancy)).toBe(148.35);
  });

  it("bail résilié sans date de sortie : fin au terme (14/02 → 14/28 j. → 400 €)", () => {
    const r = computeProratedPeriodRent({
      periodStart: new Date(2026, 1, 1),
      periodEnd: new Date(2026, 1, 28),
      lease: proratedLease({ currentRentHT: 800, status: "RESILIE", endDate: new Date(2026, 1, 14) }),
    });
    expect(r.rentHT).toBe(400);
  });

  it("bail arrivé à terme mais non résilié (tacite reconduction) : période entière", () => {
    const r = computeProratedPeriodRent({
      periodStart: new Date(2026, 1, 1),
      periodEnd: new Date(2026, 1, 28),
      lease: proratedLease({ currentRentHT: 800, status: "EN_COURS", endDate: new Date(2026, 1, 14) }),
    });
    expect(r.rentHT).toBe(800);
    expect(r.prorataLabel).toBe("");
  });
});

describe("franchise et occupation", () => {
  it("franchise d'un mois sur une entrée au 15/01 : février payé du 15 au 28 (14/28 j.)", () => {
    expect(firstPaidDay(new Date(2026, 0, 15), 1)).toEqual(new Date(2026, 1, 15));
    const r = computeProratedPeriodRent({
      periodStart: new Date(2026, 1, 1),
      periodEnd: new Date(2026, 1, 28),
      lease: proratedLease({ startDate: new Date(2026, 0, 15), currentRentHT: 800, rentFreeMonths: 1 }),
    });
    // 800 × 14 / 28 = 400 ; les provisions restent dues sur le mois entier
    expect(r.rentHT).toBe(400);
    expect(r.occupancy.factor).toBe(1);
  });

  it("leaseOccupancyEnd : la sortie effective prime, puis la fin d'un bail résilié", () => {
    expect(leaseOccupancyEnd({ startDate: new Date(2020, 0, 1), exitDate: new Date(2026, 2, 3), endDate: new Date(2027, 0, 1), status: "EN_COURS" })).toEqual(new Date(2026, 2, 3));
    expect(leaseOccupancyEnd({ startDate: new Date(2020, 0, 1), endDate: new Date(2026, 0, 1), status: "RESILIE" })).toEqual(new Date(2026, 0, 1));
    expect(leaseOccupancyEnd({ startDate: new Date(2020, 0, 1), endDate: new Date(2026, 0, 1), status: "CONTENTIEUX" })).toBeNull();
  });

  it("computePeriodOccupancy : aucune occupation si la sortie précède la période", () => {
    const occ = computePeriodOccupancy(new Date(2026, 3, 1), new Date(2026, 3, 30), new Date(2020, 0, 1), new Date(2026, 2, 31));
    expect(occ.occupiedDays).toBe(0);
    expect(occ.factor).toBe(0);
  });
});

describe("computeRevisionProrata — sous-période occupée", () => {
  it("révision au 01/03 et sortie le 15/03 sur un trimestre : jours rapportés au trimestre", () => {
    // T1 2026 = 90 j. ; avant révision 01/01–28/02 = 59 j., après 01/03–15/03 = 15 j.
    // 3 000 × 59/90 = 1 966,67 ; 3 300 × 15/90 = 550
    const r = computeRevisionProrata(
      [{ effectiveDate: new Date(2026, 2, 1), previousRentHT: 3000, newRentHT: 3300 }],
      new Date(2026, 0, 1), new Date(2026, 2, 31), 0, "A1", "T1 2026", "—",
      { start: new Date(2026, 0, 1), end: new Date(2026, 2, 15) },
    );
    expect(r?.lines[0]?.totalHT).toBe(1966.67);
    expect(r?.lines[1]?.totalHT).toBe(550);
  });
});
