/**
 * Extraction de nuit du texte des PDF restés sans texte (décision « Extraire
 * l'existant » de l'utilisateur, 17/12/2026, et revue R18) : documents anciens,
 * mais aussi ceux que les routes de dépôt sans extraction (import d'archive,
 * dépôt depuis l'immeuble, portail, archive de signature…) créent encore. Seule la
 * dernière version de chaque document est traitée, pour la recherche dans le
 * contenu (`searchDocumentContent`, dernière version stricte).
 *
 * Retenus : `fullText` NULL, PDF, fichier en stockage, non supprimé ; dernière
 * version de sa famille (aucune version plus récente non supprimée) ; pour une
 * version, document d'origine non supprimé ; déposé depuis plus d'une heure
 * (l'extraction du dépôt, en arrière-plan, a eu lieu). Ni versions remplacées, ni
 * supprimées, ni autres formats.
 *
 * Débit (décision D1 du 17/12/2026, « Lots jusqu'à 240 s ») : lots de 25
 * enchaînés tant que le passage a duré moins de 240 s ; durée contrôlée avant
 * chaque document ; téléchargement limité à 30 s (`downloadDocumentFile`) ; marge
 * avant les 300 s de la fonction.
 *
 * Marqueur sans migration : `fullText = ''` = traité, sans texte ; plus repris, et
 * introuvable par le contenu (dernière version stricte). Posé seulement (décision
 * D2 du 17/12/2026, « Seulement si absent ») :
 * - PDF sans couche texte (scanné) ;
 * - PDF téléchargé mais illisible (analyse en échec : chiffré, corrompu) — un
 *   nouvel essai donnerait le même résultat ;
 * - fichier absent du stockage, confirmé par le stockage (404 ou « Object not
 *   found »).
 * Délai dépassé, erreur 5xx, limite de débit ou erreur réseau : rien de marqué, le
 * document reste en file. Trois échecs de ce type de suite arrêtent le passage,
 * même après des réussites (stockage tenu pour indisponible). Écriture
 * conditionnée à `fullText IS NULL` : un texte écrit entre-temps n'est jamais
 * écrasé.
 *
 * Pas de quota de lectures IA : extraction locale (`readPdfText`), aucun modèle.
 */
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { downloadDocumentFile, readPdfText } from "@/lib/document-fulltext";

/** Documents par lot (une requête de sélection par lot). */
export const TEXT_BACKFILL_BATCH_SIZE = 25;
/** Au-delà, aucun nouveau document n'est commencé (la route a 300 s). */
export const TEXT_BACKFILL_MAX_DURATION_MS = 240_000;
/** Délai après le dépôt avant reprise (extraction du dépôt en arrière-plan). */
export const TEXT_BACKFILL_MIN_AGE_MS = 60 * 60 * 1000;
/** Échecs de téléchargement consécutifs (hors fichier absent) qui arrêtent le passage. */
export const TEXT_BACKFILL_STORAGE_FAILURE_LIMIT = 3;

/** Sélection d'un lot ; `excluded` : documents déjà tentés pendant ce passage. */
export function textBackfillCandidatesSql(
  now: Date = new Date(),
  limit = TEXT_BACKFILL_BATCH_SIZE,
  excluded: string[] = [],
): Prisma.Sql {
  const cutoff = new Date(now.getTime() - TEXT_BACKFILL_MIN_AGE_MS);
  return Prisma.sql`
    SELECT d."id", d."storagePath"
    FROM "Document" d
    WHERE d."fullText" IS NULL
      AND d."mimeType" = 'application/pdf'
      AND d."storagePath" IS NOT NULL
      AND d."deletedAt" IS NULL
      AND d."createdAt" < ${cutoff}
      AND NOT (d."id" = ANY(${excluded}::text[]))
      AND (
        d."versionOf" IS NULL
        OR EXISTS (SELECT 1 FROM "Document" p WHERE p."id" = d."versionOf" AND p."deletedAt" IS NULL)
      )
      AND NOT EXISTS (
        SELECT 1 FROM "Document" n
        WHERE n."versionOf" = COALESCE(d."versionOf", d."id")
          AND n."id" <> d."id"
          AND n."deletedAt" IS NULL
          AND n."versionNumber" > d."versionNumber"
      )
    ORDER BY random()
    LIMIT ${limit}
  `;
}

export type TextBackfillReport = {
  /** Documents tentés. */
  total: number;
  /** Lots sélectionnés. */
  batches: number;
  /** Texte extrait et enregistré. */
  extracted: number;
  /** PDF sans couche texte (scanné) : marqué traité. */
  empty: number;
  /** PDF téléchargé mais illisible : marqué traité, compté en échec. */
  unreadable: number;
  /** Fichier absent du stockage (confirmé) : marqué traité, compté en échec. */
  missing: number;
  /** Téléchargement en échec passager : laissé en file, compté en échec. */
  unavailable: number;
  /** Écrit entre-temps par un autre traitement : rien à faire. */
  skipped: number;
  stoppedReason: "storage-unavailable" | "time-limit" | null;
};

async function store(documentId: string, fullText: string): Promise<boolean> {
  const written = await prisma.document.updateMany({ where: { id: documentId, fullText: null }, data: { fullText } });
  return written.count > 0;
}

export async function runTextBackfill(options: { now?: Date; clock?: () => number } = {}): Promise<TextBackfillReport> {
  const clock = options.clock ?? Date.now;
  const startedAt = clock();
  const report: TextBackfillReport = {
    total: 0, batches: 0, extracted: 0, empty: 0, unreadable: 0, missing: 0, unavailable: 0, skipped: 0, stoppedReason: null,
  };
  const attempted: string[] = [];
  let consecutiveFailures = 0;
  const timeUp = () => clock() - startedAt >= TEXT_BACKFILL_MAX_DURATION_MS;

  while (report.stoppedReason === null) {
    if (timeUp()) {
      report.stoppedReason = "time-limit";
      break;
    }
    const batch = await prisma.$queryRaw<Array<{ id: string; storagePath: string }>>(
      textBackfillCandidatesSql(options.now ?? new Date(), TEXT_BACKFILL_BATCH_SIZE, attempted),
    );
    if (batch.length === 0) break;
    report.batches += 1;

    for (const doc of batch) {
      if (timeUp()) {
        report.stoppedReason = "time-limit";
        break;
      }
      const file = await downloadDocumentFile(doc.storagePath);
      if (!file.ok && file.reason === "not-configured") {
        report.stoppedReason = "storage-unavailable";
        break;
      }
      attempted.push(doc.id);
      report.total += 1;

      if (!file.ok && file.reason === "not-found") {
        consecutiveFailures = 0;
        if (await store(doc.id, "")) report.missing += 1;
        else report.skipped += 1;
        continue;
      }
      if (!file.ok) {
        report.unavailable += 1;
        consecutiveFailures += 1;
        if (consecutiveFailures >= TEXT_BACKFILL_STORAGE_FAILURE_LIMIT) {
          report.stoppedReason = "storage-unavailable";
          break;
        }
        continue;
      }
      consecutiveFailures = 0;

      let text: string | null;
      try {
        text = await readPdfText(file.buffer);
      } catch {
        text = null;
      }
      if (!(await store(doc.id, text ?? ""))) report.skipped += 1;
      else if (text === null) report.unreadable += 1;
      else if (text === "") report.empty += 1;
      else report.extracted += 1;
    }
  }
  return report;
}
