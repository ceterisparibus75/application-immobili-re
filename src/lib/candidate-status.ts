import type { CandidateStatus } from "@/generated/prisma/client";

/**
 * Règles partagées des statuts de candidature (audit A566 à A568, 16/12/2026).
 *
 * - Dossier **clos** : refusé (`REJECTED`) ou désisté (`WITHDRAWN`). Il sort du
 *   suivi actif ; il ne se convertit pas en locataire sans réouverture.
 * - Candidature **active** : tout dossier non clos, « Accepté » compris (A567 :
 *   une seule définition pour le tableau Candidatures et le parcours Mise en
 *   location).
 */
export const CANDIDATE_CLOSED_STATUSES = ["REJECTED", "WITHDRAWN"] as const satisfies readonly CandidateStatus[];

const ALL_STATUSES: readonly CandidateStatus[] = [
  "NEW",
  "CONTACTED",
  "VISIT_SCHEDULED",
  "VISIT_DONE",
  "DOSSIER_RECEIVED",
  "DOSSIER_VALIDATED",
  "ACCEPTED",
  "REJECTED",
  "WITHDRAWN",
];

export function isCandidateClosed(status: string): boolean {
  return (CANDIDATE_CLOSED_STATUSES as readonly string[]).includes(status);
}

/** Filtre Prisma des candidatures actives d'une société (A567). */
export function activeCandidateWhere(societyId: string) {
  return { societyId, status: { notIn: [...CANDIDATE_CLOSED_STATUSES] } };
}

/** Filtre de statut de la prise de conversion : dossier non clos (A566). */
export function convertibleCandidateStatusFilter() {
  return { notIn: [...CANDIDATE_CLOSED_STATUSES] };
}

/**
 * Score moyen des seuls dossiers notés (A568) : une note absente n'est pas un
 * zéro, et une moyenne de 0 reste une moyenne. `average` est nul s'il n'y a
 * aucun dossier noté.
 */
export function averageCandidateScore(candidates: readonly { score: number | null }[]): {
  average: number | null;
  scoredCount: number;
} {
  const scores = candidates
    .map((c) => c.score)
    .filter((score): score is number => typeof score === "number" && Number.isFinite(score));
  if (scores.length === 0) return { average: null, scoredCount: 0 };
  return {
    average: Math.round(scores.reduce((sum, score) => sum + score, 0) / scores.length),
    scoredCount: scores.length,
  };
}

const TRANSITION = /^(?:Statut changé|Dossier rouvert) : ([A-Z_]+) → ([A-Z_]+)$/;

/**
 * Étape rendue à un dossier clos qu'on rouvre (A566) : l'étape active qui
 * précédait la dernière clôture, lue dans l'historique (du plus récent au plus
 * ancien) ; à défaut, « Nouveau ».
 */
export function reopenTargetStatus(
  currentStatus: CandidateStatus,
  historyNewestFirst: readonly (string | null)[],
): CandidateStatus {
  for (const content of historyNewestFirst) {
    const match = content ? TRANSITION.exec(content.trim()) : null;
    if (!match || match[2] !== currentStatus) continue;
    const previous = match[1] as CandidateStatus;
    if (ALL_STATUSES.includes(previous) && !isCandidateClosed(previous)) return previous;
    return "NEW";
  }
  return "NEW";
}
