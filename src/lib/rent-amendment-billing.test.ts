// A14 (audit du 17/12/2026) : un avenant qui porte le loyer HT de 1 000 € à
// 1 200 € au 01/01/2027 est reporté sur le bail dès sa saisie. La facturation
// doit retenir le loyer en vigueur à la date de la période (historique des
// avenants, comme celui des révisions), y compris en UTC (production).
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const previousTz = process.env.TZ;
process.env.TZ = "UTC";

import { prismaMock } from "@/test/mocks/prisma";
import { buildRevisionProrataLines, computeProratedPeriodRent, computeRevisionProrata, rentHistory } from "./rent-period";
import { rentInForce } from "./rent-in-force";
import { buildRentCallLines } from "@/actions/invoice-shared";

beforeAll(() => {
  process.env.TZ = "UTC";
});
afterAll(() => {
  process.env.TZ = previousTz;
});

/** Minuit à Paris du jour civil donné (instant stocké en base). */
function parisMidnight(year: number, month: number, day: number): Date {
  const offsetHours = month >= 4 && month <= 10 ? 2 : 1;
  return new Date(Date.UTC(year, month - 1, day) - offsetHours * 3_600_000);
}

const AMENDMENT = { effectiveDate: parisMidnight(2027, 1, 1), previousRentHT: 1000, newRentHT: 1200 };

function lease(overrides: Record<string, unknown> = {}) {
  return {
    id: "bail-1",
    startDate: parisMidnight(2020, 1, 1),
    entryDate: null,
    endDate: parisMidnight(2029, 1, 1),
    exitDate: null,
    status: "EN_COURS",
    // Loyer déjà remplacé par l'avenant lors de sa saisie en décembre 2026.
    currentRentHT: 1200,
    progressiveRent: null,
    rentFreeMonths: 0,
    rentSteps: [],
    rentRevisions: [],
    amendments: [AMENDMENT],
    paymentFrequency: "MENSUEL",
    vatApplicable: false,
    vatRate: 0,
    chargeProvisions: [],
    ...overrides,
  };
}

async function rentCall(l: ReturnType<typeof lease>, periodStart: Date, periodEnd: Date) {
  const prorated = computeProratedPeriodRent({ periodStart, periodEnd, lease: l });
  return buildRentCallLines({
    lease: l, prorated, periodStart, periodEnd, lotLabel: "A1", periodLabel: "période", revisionsFromLease: true,
  });
}

describe("A14 — loyer d'un avenant à effet futur", () => {
  it("décembre 2026 est facturé 1 000 € malgré l'avenant à 1 200 € au 01/01/2027 déjà saisi", async () => {
    const r = await rentCall(lease(), parisMidnight(2026, 12, 1), parisMidnight(2026, 12, 31));
    expect(r.rentHT).toBe(1000);
    expect(r.lines).toHaveLength(1);
  });

  it("janvier 2027 est facturé 1 200 €", async () => {
    const r = await rentCall(lease(), parisMidnight(2027, 1, 1), parisMidnight(2027, 1, 31));
    expect(r.rentHT).toBe(1200);
  });

  it("date d'effet en cours de période : prorata 1 000 € × 15/31 + 1 200 € × 16/31", async () => {
    const l = lease({ amendments: [{ ...AMENDMENT, effectiveDate: parisMidnight(2027, 1, 16) }] });
    const r = await rentCall(l, parisMidnight(2027, 1, 1), parisMidnight(2027, 1, 31));
    expect(r.lines.map((line) => line.totalHT)).toEqual([483.87, 619.35]);
    expect(r.lines[0]!.label).toContain("avant avenant, 15/31 j.");
    expect(r.lines[1]!.label).toContain("avenant au 16/01/2027, 16/31 j.");
  });

  it("chaîne révision puis avenant : chaque période retrouve le loyer de sa date", () => {
    const history = rentHistory(
      [{ effectiveDate: parisMidnight(2026, 7, 1), previousRentHT: 950, newRentHT: 1000 }],
      [AMENDMENT, { effectiveDate: parisMidnight(2026, 3, 1), previousRentHT: 900, newRentHT: null }]
    );
    expect(history.map((h) => h.newRentHT)).toEqual([1000, 1200]);
    expect(rentInForce({ currentRentHT: 1200, rentRevisions: history.filter((h) => h.source !== "AVENANT"), amendments: [AMENDMENT] }, parisMidnight(2026, 6, 15))).toBe(950);
    expect(rentInForce({ currentRentHT: 1200, amendments: [AMENDMENT] }, parisMidnight(2026, 12, 15))).toBe(1000);
    expect(rentInForce({ currentRentHT: 1200, amendments: [AMENDMENT] }, parisMidnight(2027, 1, 1))).toBe(1200);
  });

  it("lecture en base : l'avenant de la période est ventilé comme une révision", async () => {
    prismaMock.rentRevision.findFirst.mockResolvedValue(null);
    prismaMock.leaseAmendment.findFirst.mockResolvedValue({
      effectiveDate: parisMidnight(2027, 1, 16), previousRentHT: 1000, newRentHT: 1200,
    } as never);
    const r = await buildRevisionProrataLines("bail-1", parisMidnight(2027, 1, 1), parisMidnight(2027, 1, 31), 0, "A1", "janv.");
    expect(r?.lines.map((line) => line.totalHT)).toEqual([483.87, 619.35]);
    expect(prismaMock.leaseAmendment.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ leaseId: "bail-1", newRentHT: { not: null }, previousRentHT: { not: null } }),
    }));
  });
});

describe("non-régression — révision en cours de mois et sortie anticipée", () => {
  it("révision au 11/03, sortie le 20/03 : 1 000 × 10/31 + 1 100 × 10/31", async () => {
    const l = lease({
      currentRentHT: 1100,
      amendments: [],
      rentRevisions: [{ effectiveDate: parisMidnight(2026, 3, 11), previousRentHT: 1000, newRentHT: 1100 }],
      status: "RESILIE",
      exitDate: parisMidnight(2026, 3, 20),
    });
    const r = await rentCall(l, parisMidnight(2026, 3, 1), parisMidnight(2026, 3, 31));
    expect(r.lines.map((line) => line.totalHT)).toEqual([322.58, 354.84]);
    expect(r.lines[0]!.label).toContain("avant révision, 10/31 j.");
  });

  it("révision au 01/03 et sortie le 15/03 sur un trimestre : jours rapportés au trimestre", () => {
    const r = computeRevisionProrata(
      [{ effectiveDate: parisMidnight(2026, 3, 1), previousRentHT: 3000, newRentHT: 3300 }],
      parisMidnight(2026, 1, 1), parisMidnight(2026, 3, 31), 0, "A1", "T1 2026", "—",
      { start: parisMidnight(2026, 1, 1), end: parisMidnight(2026, 3, 15) },
    );
    expect(r?.lines[0]?.totalHT).toBe(1966.67);
    expect(r?.lines[1]?.totalHT).toBe(550);
  });
});
