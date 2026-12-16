import { getParisDateParts, parisMonthStart, PARIS_TIME_ZONE } from "@/lib/paris-date";

/**
 * Fenêtre couverte par un rapport de consultation de dataroom — module PUR (utilisable côté
 * client). Testé.
 *
 * - Quotidien : dernières 24 heures ; hebdomadaire : 7 derniers jours (fenêtres glissantes).
 * - Mensuel (A448, décision de l'utilisateur du 16/12/2026) : le MOIS CIVIL PRÉCÉDENT, du 1er
 *   au dernier jour, en jour civil de Paris — bornes `[1er du mois précédent 00:00 Paris ;
 *   1er du mois en cours 00:00 Paris[`. Un rapport repris en retard (le 3) couvre toujours le
 *   mois précédent. Avant : 30 derniers jours glissants, qui laissaient un jour sans détail
 *   après un mois de 31 jours.
 */

export type DataroomReportWindowFrequency = "DAILY" | "WEEKLY" | "MONTHLY";

export type DataroomReportWindow = {
  since: Date;
  /** Borne exclue (mensuel seulement). */
  until?: Date;
  /** Complément de « sur … » dans le courriel. */
  label: string;
};

const DAY_MS = 86_400_000;

/** « novembre 2026 » : mois civil de Paris commençant à `monthStart`. */
export function formatParisMonth(monthStart: Date): string {
  return monthStart.toLocaleDateString("fr-FR", { month: "long", year: "numeric", timeZone: PARIS_TIME_ZONE });
}

/** Mois civil précédant celui de `now` (Paris) : bornes et libellé. */
export function previousParisMonth(now: Date): { since: Date; until: Date; monthLabel: string } {
  const { year, month } = getParisDateParts(now);
  const since = parisMonthStart(year, month - 1);
  const until = parisMonthStart(year, month);
  return { since, until, monthLabel: formatParisMonth(since) };
}

export function dataroomReportWindow(frequency: DataroomReportWindowFrequency, now: Date): DataroomReportWindow {
  if (frequency === "MONTHLY") {
    const { since, until, monthLabel } = previousParisMonth(now);
    const lastDay = new Date(until.getTime() - 1).toLocaleDateString("fr-FR", { day: "numeric", timeZone: PARIS_TIME_ZONE });
    return { since, until, label: `le mois de ${monthLabel} (du 1er au ${lastDay})` };
  }
  if (frequency === "DAILY") return { since: new Date(now.getTime() - DAY_MS), label: "les dernières 24 heures" };
  return { since: new Date(now.getTime() - 7 * DAY_MS), label: "les 7 derniers jours" };
}

/**
 * Mois couvert par le prochain rapport mensuel, pour le réglage : le mois précédent tant que
 * le rapport du mois en cours n'est pas parti (`lastSentPeriod` ≠ `M:<mois en cours>`), sinon
 * le mois en cours (rapport du 1er du mois suivant).
 */
export function nextMonthlyReportCoverage(now: Date, lastSentPeriod?: string): string {
  const { year, month } = getParisDateParts(now);
  const currentKey = `M:${year}-${String(month).padStart(2, "0")}`;
  return lastSentPeriod === currentKey
    ? formatParisMonth(parisMonthStart(year, month))
    : formatParisMonth(parisMonthStart(year, month - 1));
}
