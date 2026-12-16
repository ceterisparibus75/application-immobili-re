/**
 * Résultat des tâches planifiées — règle commune (audit Codex du 16/12/2026,
 * A248). Module testé.
 *
 * Une tâche qui agrège des opérations (comptes synchronisés, courriels
 * envoyés, documents relus…) compte ses réussites et ses échecs, puis répond
 * par `cronJsonResponse` :
 * - aucun échec → HTTP 200, `success: true`, `outcome: "success"` ;
 * - des échecs et au moins une réussite → HTTP 207, `success: false`,
 *   `outcome: "partial"` ;
 * - des échecs et aucune réussite → HTTP 500, `success: false`,
 *   `outcome: "failure"`.
 * Les opérations écartées sans être tentées (rien à faire, compte inactif…)
 * ne comptent ni comme réussite ni comme échec. Avant, sync-bank et ai-retry
 * répondaient 200 `success: true` même quand tout avait échoué, et la route de
 * rattrapage `daily-maintenance`, qui juge sur le statut HTTP, les croyait
 * réussies. `readCronOutcome` relit cette réponse (statut HTTP + champ
 * `outcome`, ou `success: false` des tâches plus anciennes).
 *
 * Il n'existe pas de table `CronRun` ni de `recordCronRun` dans MyGestia
 * (constat du 16/12/2026) : le statut HTTP et le corps sont la trace lue par
 * Vercel (journaux des tâches) et par `daily-maintenance`.
 */
import { NextResponse } from "next/server";

export type CronOutcome = "success" | "partial" | "failure";

export const CRON_PARTIAL_HTTP_STATUS = 207;
export const CRON_FAILURE_HTTP_STATUS = 500;

/** Issue d'un passage d'après ses réussites et ses échecs. */
export function cronOutcome(succeeded: number, failed: number): CronOutcome {
  if (failed <= 0) return "success";
  if (succeeded <= 0) return "failure";
  return "partial";
}

export function cronHttpStatus(outcome: CronOutcome): number {
  if (outcome === "failure") return CRON_FAILURE_HTTP_STATUS;
  if (outcome === "partial") return CRON_PARTIAL_HTTP_STATUS;
  return 200;
}

/** Réponse d'une tâche planifiée selon la règle commune. */
export function cronJsonResponse(
  body: Record<string, unknown>,
  counts: { succeeded: number; failed: number }
): NextResponse {
  const outcome = cronOutcome(counts.succeeded, counts.failed);
  return NextResponse.json(
    { ...body, success: outcome === "success", outcome },
    { status: cronHttpStatus(outcome) }
  );
}

/**
 * Relit l'issue d'une tâche appelée (route de rattrapage `daily-maintenance`) :
 * pas de réponse ou statut d'échec → échec ; 207, `outcome: "partial"` ou
 * `success: false` sur un statut 2xx → partiel ; sinon réussite.
 */
export function readCronOutcome(httpStatus: number | null, body: unknown): CronOutcome {
  if (httpStatus === null || httpStatus < 200 || httpStatus >= 300) return "failure";
  const record = body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  if (record?.outcome === "failure") return "failure";
  if (httpStatus === CRON_PARTIAL_HTTP_STATUS || record?.outcome === "partial" || record?.success === false) {
    return "partial";
  }
  return "success";
}
