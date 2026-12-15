import { describe, expect, it } from "vitest";
import {
  computeSeasonalYearStats,
  seasonalBookingsInYearWhere,
  seasonalNightsInYear,
} from "./seasonal-stats";

const stay = (checkIn: string, checkOut: string, netRevenue: number) => ({
  checkIn: new Date(checkIn),
  checkOut: new Date(checkOut),
  netRevenue,
});

describe("indicateurs annuels de la location saisonnière (A114)", () => {
  it("ne compte pas les réservations des années suivantes", () => {
    const stats = computeSeasonalYearStats(
      [stay("2026-07-01", "2026-07-08", 700), stay("2027-07-01", "2027-07-08", 900)],
      2026
    );
    expect(stats.nights).toBe(7);
    expect(stats.netRevenue).toBe(700);
  });

  it("borne la requête à [1er janvier, 1er janvier suivant[ (heure de Paris)", () => {
    const where = seasonalBookingsInYearWhere(2026);
    expect(where.checkIn.lt.toISOString()).toBe("2026-12-31T23:00:00.000Z");
    expect(where.checkOut.gt.toISOString()).toBe("2025-12-31T23:00:00.000Z");
    expect(where.status.notIn).toEqual(["CANCELLED", "NO_SHOW"]);
  });

  it("répartit une réservation à cheval sur deux années au prorata des nuitées", () => {
    // 30/12/2026 → 02/01/2027 : 3 nuits, 2 en 2026 (30 et 31/12), 1 en 2027.
    const booking = stay("2026-12-30", "2027-01-02", 300);
    expect(seasonalNightsInYear(booking, 2026)).toBe(2);
    expect(seasonalNightsInYear(booking, 2027)).toBe(1);
    expect(computeSeasonalYearStats([booking], 2026)).toMatchObject({ nights: 2, netRevenue: 200 });
    expect(computeSeasonalYearStats([booking], 2027)).toMatchObject({ nights: 1, netRevenue: 100 });
  });

  it("calcule l'occupation sur 366 jours en année bissextile", () => {
    const stats = computeSeasonalYearStats([stay("2028-01-01", "2028-02-01", 3100)], 2028);
    expect(stats.daysInYear).toBe(366);
    expect(stats.occupancyRate).toBe(Math.round((31 / 366) * 100));
  });
});

describe("fiche du logement : indicateurs sur toutes les réservations (A115)", () => {
  it("25 nuitées à 100 € donnent 25 nuitées et 2 500 €, pas 20 et 2 000 €", () => {
    const bookings = Array.from({ length: 25 }, (_, index) => {
      const day = String(index + 1).padStart(2, "0");
      const next = String(index + 2).padStart(2, "0");
      return stay(`2026-03-${day}`, `2026-03-${next}`, 100);
    });
    const stats = computeSeasonalYearStats(bookings, 2026);
    expect(stats.nights).toBe(25);
    expect(stats.netRevenue).toBe(2500);
    expect(stats.averageNightRate).toBe(100);
  });
});
