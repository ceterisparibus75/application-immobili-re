import { describe, it, expect } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import {
  resolveRentFromRevisions,
  computeRentForPeriod,
  computeRevisionProrata,
  buildRevisionProrataLines,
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
