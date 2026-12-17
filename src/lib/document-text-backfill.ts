/**
 * Extraction de nuit du texte des PDF restés sans texte (décision « Extraire
 * l'existant » de l'utilisateur, 17/12/2026, revues R18 et R19) : documents
 * anciens, mais aussi ceux que les routes de dépôt sans extraction (import
 * d'archive, dépôt depuis l'immeuble, portail, archive de signature…) créent
 * encore. Seule la dernière version de chaque document est traitée, pour la
 * recherche dans le contenu (`searchDocumentContent`, dernière version stricte).
 *
 * Retenus : `fullText` NULL, PDF, fichier en stockage, non supprimé, taille connue
 * inférieure à 50 Mo ; dernière version de sa famille (aucune version plus récente
 * non supprimée) ; pour une version, document d'origine non supprimé ; déposé
 * depuis plus d'une heure (l'extraction du dépôt, en arrière-plan, a eu lieu).
 *
 * Débit (décision « Lots jusqu'à 240 s », bornée par la revue R19) : lots de 25
 * enchaînés ; aucun document commencé après 200 s ; téléchargement limité à 60 s
 * (le dépôt s'arrête à 30 s : un fichier lent au dépôt reste lisible la nuit) ;
 * analyse limitée aux 60 premières pages (`readPdfText`). Pire cas : 200 s + 60 s
 * + quelques secondes, sous les 300 s de la fonction. Un fichier de plus de 50 Mo
 * de taille inconnue (ou fausse) en base est mesuré au téléchargement : sa taille est enregistrée
 * (`fileSize`), il n'est pas analysé et sort de la sélection.
 *
 * Marqueur sans migration : `fullText = ''` = traité, sans texte ; plus repris, et
 * introuvable par le contenu. Posé seulement :
 * - PDF sans couche texte (scanné) ;
 * - erreur propre au fichier (décision « Erreurs du fichier ») : PDF invalide,
 *   protégé par mot de passe ou corrompu (`isPdfFileError`) ;
 * - fichier absent selon le message du stockage (décision « Selon le message ») :
 *   « Object not found » ou `NoSuchKey` (`classifyStorageError`).
 * Rien n'est marqué, et le document reste en file, dans tous les autres cas :
 * - échec passager (délai, 408, 429, 5xx, réseau) ; 3 de suite arrêtent le
 *   passage, même après des réussites ;
 * - configuration du stockage en cause (« Bucket not found », 404 nu, page HTML,
 *   401, 403…) : arrêt immédiat, signalé (`reportError`) ;
 * - analyse impossible pour une autre raison que le fichier (module ou worker
 *   introuvable, erreur inattendue) : arrêt immédiat, signalé.
 * Écriture conditionnée à `fullText IS NULL` : un texte écrit entre-temps n'est
 * jamais écrasé.
 *
 * Pas de quota de lectures IA : extraction locale (`readPdfText`), aucun modèle.
 */
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { DOCUMENT_FULLTEXT_MAX_FILE_SIZE, downloadDocumentFile, isPdfFileError, readPdfText } from "@/lib/document-fulltext";
import { reportError } from "@/lib/non-blocking-log";

/** Documents par lot (une requête de sélection par lot). */
export const TEXT_BACKFILL_BATCH_SIZE = 25;
/** Au-delà, aucun nouveau document n'est commencé (la route a 300 s). */
export const TEXT_BACKFILL_MAX_DURATION_MS = 200_000;
/** Délai maximal d'un téléchargement la nuit. */
export const TEXT_BACKFILL_DOWNLOAD_TIMEOUT_MS = 60_000;
/** Taille au-delà de laquelle un PDF n'est pas lu la nuit (octets). */
export const TEXT_BACKFILL_MAX_FILE_SIZE = DOCUMENT_FULLTEXT_MAX_FILE_SIZE;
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
      AND (d."fileSize" IS NULL OR d."fileSize" <= ${TEXT_BACKFILL_MAX_FILE_SIZE})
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
  /** PDF invalide, protégé ou corrompu : marqué traité (information, pas un échec). */
  unreadable: number;
  /** Fichier absent selon le stockage : marqué traité (information, pas un échec). */
  missing: number;
  /** Plus de 50 Mo : taille enregistrée, non lu. */
  tooLarge: number;
  /** Téléchargement en échec passager : laissé en file, compté en échec. */
  unavailable: number;
  /** Écrit entre-temps par un autre traitement : rien à faire. */
  skipped: number;
  /**
   * `storage-unavailable` : 3 échecs passagers de suite ; `storage-misconfigured` :
   * stockage non configuré ou réponse de configuration ; `parser-unavailable` :
   * analyse impossible hors fichier ; `time-limit` : 200 s atteintes.
   */
  stoppedReason: "storage-unavailable" | "storage-misconfigured" | "parser-unavailable" | "time-limit" | null;
};

async function store(documentId: string, fullText: string): Promise<boolean> {
  const written = await prisma.document.updateMany({ where: { id: documentId, fullText: null }, data: { fullText } });
  return written.count > 0;
}

export async function runTextBackfill(options: { now?: Date; clock?: () => number } = {}): Promise<TextBackfillReport> {
  const clock = options.clock ?? Date.now;
  const startedAt = clock();
  const report: TextBackfillReport = {
    total: 0, batches: 0, extracted: 0, empty: 0, unreadable: 0, missing: 0, tooLarge: 0, unavailable: 0, skipped: 0, stoppedReason: null,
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
      const file = await downloadDocumentFile(doc.storagePath, TEXT_BACKFILL_DOWNLOAD_TIMEOUT_MS);
      if (!file.ok && (file.reason === "not-configured" || file.reason === "misconfigured")) {
        report.stoppedReason = "storage-misconfigured";
        if (file.reason === "misconfigured") {
          reportError("cron/extract-document-text", file.error ?? new Error("Réponse du stockage non reconnue"), { documentId: doc.id });
        }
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

      if (file.buffer.length > TEXT_BACKFILL_MAX_FILE_SIZE) {
        // Taille réelle enregistrée (inconnue ou fausse en base) : le document sort de la sélection.
        await prisma.document.updateMany({ where: { id: doc.id }, data: { fileSize: file.buffer.length } });
        report.tooLarge += 1;
        continue;
      }

      let text: string;
      try {
        text = await readPdfText(file.buffer);
      } catch (error) {
        if (!isPdfFileError(error)) {
          report.total -= 1;
          report.stoppedReason = "parser-unavailable";
          reportError("cron/extract-document-text", error, { documentId: doc.id });
          break;
        }
        if (await store(doc.id, "")) report.unreadable += 1;
        else report.skipped += 1;
        continue;
      }
      if (!(await store(doc.id, text))) report.skipped += 1;
      else if (text === "") report.empty += 1;
      else report.extracted += 1;
    }
  }
  return report;
}
