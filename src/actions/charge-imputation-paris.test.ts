// A13 (audit du 17/12/2026) : l'appartenance d'une charge à la période
// d'occupation se juge en jours civils Europe/Paris, y compris quand le
// processus tourne en UTC (production) et que les instants sont stockés à
// minuit heure de Paris.
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const previousTz = process.env.TZ;
process.env.TZ = "UTC";

import {
  chargeAmountForPeriod,
  computeBuildingRegularization,
  dateOnlyIso,
  inclusiveDays,
  type RegularizationCharge,
  type RegularizationLease,
} from "./charge-shared";

beforeAll(() => {
  process.env.TZ = "UTC";
});
afterAll(() => {
  process.env.TZ = previousTz;
});

/** Minuit à Paris du jour civil donné (instant stocké en base). */
function parisMidnight(year: number, month: number, day: number): Date {
  // Heure d'été (UTC+2) d'avril à octobre inclus pour les dates utilisées ici.
  const offsetHours = month >= 4 && month <= 10 ? 2 : 1;
  return new Date(Date.UTC(year, month - 1, day) - offsetHours * 3_600_000);
}

const PERIOD_START = parisMidnight(2026, 1, 1);
const PERIOD_END = parisMidnight(2026, 12, 31);
const LOTS = [{ id: "A", area: 50, commonShares: 100 }];

function charge(amount: number, dates: Pick<RegularizationCharge, "date" | "periodStart" | "periodEnd">): RegularizationCharge {
  return {
    amount,
    ...dates,
    category: { id: "cat", name: "Entretien", nature: "RECUPERABLE", recoverableRate: 100, allocationMethod: "TANTIEME", allocationKeys: [] },
  };
}

const leaving: RegularizationLease = {
  id: "sortant",
  leaseType: "COMMERCIAL_369",
  status: "RESILIE",
  startDate: parisMidnight(2020, 1, 1),
  exitDate: parisMidnight(2026, 6, 30),
  lotIds: ["A"],
  calledProvisions: 0,
};
const entering: RegularizationLease = {
  id: "entrant",
  leaseType: "COMMERCIAL_369",
  status: "EN_COURS",
  startDate: parisMidnight(2026, 7, 1),
  entryDate: parisMidnight(2026, 7, 1),
  lotIds: ["A"],
  calledProvisions: 0,
};

describe("A13 — imputation des charges en jours civils Europe/Paris (processus en UTC)", () => {
  it("le fuseau du test est bien UTC", () => {
    expect(new Date(2026, 0, 1).getTimezoneOffset()).toBe(0);
  });

  it("une charge de 300 € datée du 01/07/2026 à 00:00 (Paris) n'est pas imputée au locataire sorti le 30/06", () => {
    const july1 = parisMidnight(2026, 7, 1);
    const { results } = computeBuildingRegularization({
      periodStart: PERIOD_START,
      periodEnd: PERIOD_END,
      charges: [charge(300, { date: july1, periodStart: july1, periodEnd: july1 })],
      buildingLots: LOTS,
      leases: [leaving, entering],
    });
    const byId = new Map(results.map((r) => [r.leaseId, r]));
    expect(byId.get("sortant")!.totalCharges).toBe(0);
    expect(byId.get("entrant")!.totalCharges).toBe(300);
  });

  it("jours civils : 01/07 à 00:00 Paris est le 01/07, pas le 30/06", () => {
    expect(dateOnlyIso(parisMidnight(2026, 7, 1))).toBe("2026-07-01");
    expect(chargeAmountForPeriod({ amount: 300, date: parisMidnight(2026, 7, 1) }, parisMidnight(2026, 1, 1), parisMidnight(2026, 6, 30))).toBe(0);
    expect(inclusiveDays(PERIOD_START, PERIOD_END)).toBe(365);
  });

  it("non-régression des proratas : 3 650 € → 1 810 € (sortie au 30/06, 181 j.) + 1 840 € (entrée au 01/07, 184 j.)", () => {
    const { results } = computeBuildingRegularization({
      periodStart: PERIOD_START,
      periodEnd: PERIOD_END,
      charges: [charge(3650, { date: parisMidnight(2026, 6, 1), periodStart: PERIOD_START, periodEnd: PERIOD_END })],
      buildingLots: LOTS,
      leases: [leaving, entering],
    });
    const byId = new Map(results.map((r) => [r.leaseId, r]));
    expect(byId.get("sortant")!.prorataDays).toBe(181);
    expect(byId.get("sortant")!.totalCharges).toBe(1810);
    expect(byId.get("entrant")!.prorataDays).toBe(184);
    expect(byId.get("entrant")!.totalCharges).toBe(1840);
  });

  it("une fin d'exercice saisie en fin de journée locale du serveur ne déborde pas sur l'exercice suivant", () => {
    // generateAnnualChargeReport passe le 31/12 ; une charge datée du
    // 01/01/2027 00:00 Paris n'appartient pas à l'exercice 2026.
    expect(chargeAmountForPeriod({ amount: 100, date: parisMidnight(2027, 1, 1) }, PERIOD_START, new Date(2026, 11, 31))).toBe(0);
    expect(chargeAmountForPeriod({ amount: 100, date: parisMidnight(2026, 12, 31) }, PERIOD_START, new Date(2026, 11, 31))).toBe(100);
  });
});
