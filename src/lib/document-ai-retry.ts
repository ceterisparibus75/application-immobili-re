/**
 * Relance des lectures IA de documents en erreur (décision du 15/12/2026).
 *
 * Règles :
 * - chaque échec de lecture (dépôt, relance automatique, relance manuelle)
 *   incrémente `Document.aiRetryCount` et date `aiLastErrorAt` ;
 * - un succès remet le compteur à 0 ;
 * - la tâche horaire `/api/cron/ai-retry` reprend les documents en erreur dont
 *   le compteur est < 3, les moins essayés d'abord, ainsi que les documents
 *   restés « pending » plus de 30 minutes (lecture jamais lancée ou interrompue,
 *   audit A66) ;
 * - un quota IA atteint ou un stockage indisponible fait aussi passer le
 *   document en erreur (daté), sans compter d'essai : ce n'est pas le fichier
 *   qui est en cause, et la tâche le reprendra ;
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

/** Délai au-delà duquel une lecture « pending » est tenue pour bloquée. */
export const DOCUMENT_AI_PENDING_STALE_MS = 30 * 60 * 1000;

/** Date avant laquelle un document « pending » est tenu pour bloqué. */
export function aiPendingStaleCutoff(now: Date = new Date()): Date {
  return new Date(now.getTime() - DOCUMENT_AI_PENDING_STALE_MS);
}

/**
 * Vrai si la lecture d'un document « pending » est bloquée : déposé (et, le cas
 * échéant, dernier échec daté) il y a plus de 30 minutes. La fiche réactive
 * alors le bouton d'analyse.
 */
export function isAiReadingStalled(
  aiStatus: string | null | undefined,
  createdAt: Date | string | null | undefined,
  now: Date = new Date(),
  aiLastErrorAt?: Date | string | null
): boolean {
  if (aiStatus !== "pending" || !createdAt) return false;
  const cutoff = aiPendingStaleCutoff(now).getTime();
  if (new Date(createdAt).getTime() >= cutoff) return false;
  return !aiLastErrorAt || new Date(aiLastErrorAt).getTime() < cutoff;
}

/** Requête de sélection de la tâche horaire (arguments de `prisma.document.findMany`). */
export function aiRetryCandidatesQuery(now: Date = new Date()) {
  const staleCutoff = aiPendingStaleCutoff(now);
  return {
    where: {
      OR: [
        { aiStatus: "error" },
        // Lecture jamais lancée ou interrompue (audit A66).
        {
          aiStatus: "pending",
          createdAt: { lt: staleCutoff },
          OR: [{ aiLastErrorAt: null }, { aiLastErrorAt: { lt: staleCutoff } }],
        },
      ],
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

/**
 * Données d'écriture d'un échec qui ne tient pas au fichier (quota IA atteint,
 * stockage indisponible) : erreur datée, compteur inchangé.
 */
export function aiReadingDeferredData(now: Date = new Date()) {
  return { aiStatus: "error", aiLastErrorAt: now };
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
