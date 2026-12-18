import type { CandidateStatus } from "@/generated/prisma/client";

/**
 * Règles partagées des statuts de candidature (audit A566 à A568, 16/12/2026).
 *
 * - Dossier **clos** : refusé (`REJECTED`) ou désisté (`WITHDRAWN`). Il sort du
 *   suivi actif ; il ne se convertit pas en locataire sans réouverture.
 * - Candidature **active** (décision de l'utilisateur du 17/12/2026, « exclure
 *   les converties ») : nouvelle ou à l'étude (`CANDIDATE_ACTIVE_STATUSES`) ET
 *   jamais convertie. Les acceptées, les converties, les refusées et les
 *   désistées ne le sont pas. Seule source pour les compteurs et les filtres
 *   (A567 : tableau Candidatures et parcours Mise en location).
 * - « Clos » n'est pas « inactif » : une candidature acceptée non convertie
 *   n'est pas active mais reste convertible.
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

/** Étapes d'une candidature active : nouvelle ou à l'étude. */
export const CANDIDATE_ACTIVE_STATUSES = [
  "NEW",
  "CONTACTED",
  "VISIT_SCHEDULED",
  "VISIT_DONE",
  "DOSSIER_RECEIVED",
  "DOSSIER_VALIDATED",
] as const satisfies readonly CandidateStatus[];

/** Candidature active : nouvelle ou à l'étude, jamais convertie. */
export function isCandidateActive(candidate: { status: string; convertedAt: Date | null }): boolean {
  return (
    candidate.convertedAt === null &&
    (CANDIDATE_ACTIVE_STATUSES as readonly string[]).includes(candidate.status)
  );
}

export function isCandidateClosed(status: string): boolean {
  return (CANDIDATE_CLOSED_STATUSES as readonly string[]).includes(status);
}

/** Filtre Prisma des candidatures actives d'une société (A567, même règle que `isCandidateActive`). */
export function activeCandidateWhere(societyId: string) {
  return {
    societyId,
    convertedAt: null,
    status: { in: [...CANDIDATE_ACTIVE_STATUSES] as CandidateStatus[] },
  };
}

/**
 * Candidatures « acceptées / converties » d'une société (bloc repliable du
 * tableau, décision du 17/12/2026) : statut « Accepté » ou conversion faite.
 * Hors compteurs ; un dossier clos non converti n'y figure pas.
 */
export function acceptedOrConvertedCandidateWhere(societyId: string) {
  return {
    societyId,
    OR: [{ status: "ACCEPTED" as const }, { convertedAt: { not: null } }],
  };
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
