/**
 * Envoi d'une planification de rapports « probablement en cours » (A446, décision de
 * l'utilisateur du 16/12/2026 : prévenir à l'écran). Module sans dépendance serveur,
 * utilisé par la tâche `send-reports` et par la page Rapports › Planification. Testé.
 *
 * Pendant l'envoi, la tâche réserve l'échéance en repoussant `nextRunAt` de
 * `SCHEDULE_CLAIM_MS` (A362). Une planification active dont `nextRunAt` est passée (due,
 * envoi imminent au prochain passage) ou tombe dans les 6 h à venir (réservation en cours,
 * ou échéance toute proche) est donc peut-être en train de partir. Seul un envoi déjà
 * réservé part quand même après une pause ou une suppression ; une planification mise en
 * pause avant sa réservation ne part pas (la réservation exige `isActive`) — d'où le
 * conditionnel de l'avertissement (revue du 16/12/2026).
 */

/**
 * Rapport vide (décision de l'utilisateur du 17/12/2026 : « Ne pas l'envoyer ») : la
 * tâche n'envoie rien, passe à l'échéance suivante et note « rien à signaler » dans
 * l'historique de la planification (journal d'audit : entité `ReportSchedule`, détail
 * `event`). Définition de « vide » par type : `ReportResult.isEmpty`.
 */
export const REPORT_NOTHING_TO_REPORT_EVENT = "RIEN_A_SIGNALER";

/** Durée de réservation d'une échéance pendant l'envoi (A362). */
export const SCHEDULE_CLAIM_MS = 6 * 60 * 60 * 1000;

export const REPORT_MAYBE_SENDING_WARNING =
  "Un rapport est peut-être en cours d'envoi : s'il a déjà commencé à partir, il sera envoyé quand même.";

export function isReportProbablySending(
  schedule: { isActive: boolean; nextRunAt: Date | string },
  now: Date = new Date(),
): boolean {
  if (!schedule.isActive) return false;
  const nextRunAt = new Date(schedule.nextRunAt).getTime();
  if (Number.isNaN(nextRunAt)) return false;
  return nextRunAt <= now.getTime() + SCHEDULE_CLAIM_MS;
}
