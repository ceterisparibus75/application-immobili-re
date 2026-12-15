/**
 * Indicateurs annuels de la location saisonnière — module PUR (audit Codex,
 * anomalies A114 et A115).
 *
 * - Période : année civile parisienne [1er janvier 00:00, 1er janvier suivant
 *   00:00[ (`calendarYearDateRange`). Une réservation compte si elle chevauche
 *   la période : arrivée avant le 1er janvier suivant ET départ après le
 *   1er janvier. Faute de borne supérieure, les réservations des années
 *   suivantes étaient comptées (A114).
 * - Réservation à cheval sur deux années : répartie AU PRORATA DES NUITÉES de
 *   chaque année (nuitées et revenu net). Le taux d'occupation se calcule déjà
 *   en nuitées sur les jours de l'année : rattacher tout le séjour à l'année
 *   d'arrivée aurait pu dépasser 100 % et compter des nuits hors période.
 * - Une nuit est datée du jour d'arrivée : le séjour du 30/12 au 02/01 compte
 *   2 nuits sur l'année N (30 et 31/12) et 1 sur N+1 (01/01).
 * - Les jours s'apprécient au calendrier parisien (`toAccountingDateKey`) :
 *   une date saisie « 2026-07-01 » est stockée à minuit UTC, lue 01/07 à Paris.
 */

import { calendarYearDateRange, toAccountingDateKey } from "@/lib/accounting-dates";

const DAY_MS = 86_400_000;

/** Statuts qui ne comptent ni dans les indicateurs ni dans les chevauchements. */
export const INACTIVE_SEASONAL_BOOKING_STATUSES = ["CANCELLED", "NO_SHOW"] as const;

export type SeasonalBookingForStats = {
  checkIn: Date;
  checkOut: Date;
  netRevenue: number;
};

export type SeasonalYearStats = {
  /** Nuitées de l'année (réservations à cheval comptées au prorata). */
  nights: number;
  /** Revenu net de l'année, au prorata des nuitées. */
  netRevenue: number;
  /** Jours de l'année (365 ou 366). */
  daysInYear: number;
  /** Taux d'occupation en % (nuitées / jours de l'année), arrondi. */
  occupancyRate: number;
  /** Revenu net moyen par nuitée de l'année (0 sans nuitée). */
  averageNightRate: number;
};

/** Numéro de jour (jours depuis l'époque) du jour civil parisien de `date`. */
function parisDayNumber(date: Date): number {
  const [year, month, day] = toAccountingDateKey(date).split("-").map(Number);
  return Math.round(Date.UTC(year, month - 1, day) / DAY_MS);
}

function roundCents(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/** Filtre Prisma des réservations actives qui chevauchent l'année civile `year`. */
export function seasonalBookingsInYearWhere(year: number) {
  const range = calendarYearDateRange(year);
  return {
    status: { notIn: [...INACTIVE_SEASONAL_BOOKING_STATUSES] },
    checkIn: { lt: range.lt },
    checkOut: { gt: range.gte },
  };
}

/** Nuitées d'un séjour [arrivée, départ[ comprises dans l'année civile `year`. */
export function seasonalNightsInYear(booking: { checkIn: Date; checkOut: Date }, year: number): number {
  const yearStart = Math.round(Date.UTC(year, 0, 1) / DAY_MS);
  const nextYearStart = Math.round(Date.UTC(year + 1, 0, 1) / DAY_MS);
  const start = Math.max(parisDayNumber(booking.checkIn), yearStart);
  const end = Math.min(parisDayNumber(booking.checkOut), nextYearStart);
  return Math.max(0, end - start);
}

/**
 * Indicateurs d'une année civile sur TOUTES les réservations fournies (aucune
 * limite de nombre : la fiche d'un logement ne calcule plus sur les 20
 * dernières, A115). Les réservations hors période comptent pour 0.
 */
export function computeSeasonalYearStats(
  bookings: readonly SeasonalBookingForStats[],
  year: number
): SeasonalYearStats {
  let nights = 0;
  let netRevenue = 0;
  for (const booking of bookings) {
    const totalNights = parisDayNumber(booking.checkOut) - parisDayNumber(booking.checkIn);
    if (totalNights <= 0) continue;
    const inYear = seasonalNightsInYear(booking, year);
    if (inYear === 0) continue;
    nights += inYear;
    netRevenue += inYear === totalNights ? booking.netRevenue : (booking.netRevenue * inYear) / totalNights;
  }
  const daysInYear = Math.round((Date.UTC(year + 1, 0, 1) - Date.UTC(year, 0, 1)) / DAY_MS);
  const roundedRevenue = roundCents(netRevenue);
  return {
    nights,
    netRevenue: roundedRevenue,
    daysInYear,
    occupancyRate: Math.round((nights / daysInYear) * 100),
    averageNightRate: nights > 0 ? roundCents(netRevenue / nights) : 0,
  };
}

/** Année civile parisienne de `date` (indicateurs « année en cours »). */
export function currentSeasonalYear(date: Date = new Date()): number {
  return Number(toAccountingDateKey(date).slice(0, 4));
}
