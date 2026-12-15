/**
 * Relance des lectures IA de documents en erreur (décision du 15/12/2026).
 *
 * Règles :
 * - chaque échec de lecture (dépôt, relance automatique, relance manuelle)
 *   incrémente `Document.aiRetryCount` et date `aiLastErrorAt` ;
 * - un succès remet le compteur à 0 ;
 * - la tâche horaire `/api/cron/ai-retry` ne reprend que les documents en
 *   erreur dont le compteur est < 3, les moins essayés d'abord ;
 * - un nouveau fichier (nouvelle version = nouvelle ligne `Document`) part à 0 ;
 * - le bouton « Relancer la lecture » remet le compteur à 0 et relance aussitôt.
 *
 * Module pur (sans Prisma) : importable côté client pour les libellés.
 */

/** Nombre d'échecs après lequel la relance automatique s'arrête. */
export const DOCUMENT_AI_MAX_ATTEMPTS = 3;

/** Documents repris à chaque passage de la tâche horaire. */
export const DOCUMENT_AI_RETRY_BATCH_SIZE = 20;

/** Formats lisibles par l'IA, seuls repris par la tâche horaire. */
export const DOCUMENT_AI_RETRY_MIME_TYPES = ["application/pdf", "image/jpeg", "image/png", "image/webp"];

/** Requête de sélection de la tâche horaire (arguments de `prisma.document.findMany`). */
export function aiRetryCandidatesQuery() {
  return {
    where: {
      aiStatus: "error",
      aiRetryCount: { lt: DOCUMENT_AI_MAX_ATTEMPTS },
      storagePath: { not: null },
      mimeType: { in: DOCUMENT_AI_RETRY_MIME_TYPES },
      deletedAt: null,
    },
    orderBy: [{ aiRetryCount: "asc" as const }, { aiLastErrorAt: "asc" as const }, { id: "asc" as const }],
    select: { id: true },
    take: DOCUMENT_AI_RETRY_BATCH_SIZE,
  };
}

/** Données d'écriture d'un échec de lecture. */
export function aiReadingFailureData(now: Date = new Date()) {
  return {
    aiStatus: "error",
    aiRetryCount: { increment: 1 },
    aiLastErrorAt: now,
  };
}

/** Champs remis à zéro par une lecture réussie (ou une relance manuelle). */
export function aiReadingResetData() {
  return { aiRetryCount: 0, aiLastErrorAt: null };
}

/** Vrai si la relance automatique a abandonné ce document. */
export function isAiReadingExhausted(aiStatus: string | null | undefined, aiRetryCount: number | null | undefined): boolean {
  return aiStatus === "error" && (aiRetryCount ?? 0) >= DOCUMENT_AI_MAX_ATTEMPTS;
}

/** Libellé de l'état « erreur » affiché sur la fiche du document. */
export function aiReadingErrorLabel(aiRetryCount: number | null | undefined): string {
  const count = aiRetryCount ?? 0;
  if (count >= DOCUMENT_AI_MAX_ATTEMPTS) {
    return `Lecture impossible après ${DOCUMENT_AI_MAX_ATTEMPTS} essais — relancez après avoir vérifié le fichier`;
  }
  if (count <= 0) return "Lecture en échec — nouvel essai automatique dans l'heure";
  return `Lecture en échec (${count} essai${count > 1 ? "s" : ""} sur ${DOCUMENT_AI_MAX_ATTEMPTS}) — nouvel essai automatique dans l'heure`;
}
