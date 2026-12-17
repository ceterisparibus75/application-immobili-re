/**
 * Extraction de nuit du texte de l'existant (décision « Extraire l'existant » de
 * l'utilisateur, 17/12/2026) : les dernières versions PDF déposées sans texte
 * (avant que `upload-version` n'extraie chaque version, ou par une route qui ne
 * l'extrayait pas) reçoivent leur texte, par lots bornés, pour la recherche dans le
 * contenu (`searchDocumentContent`, dernière version stricte).
 *
 * Retenus : `fullText` NULL, PDF, fichier en stockage, non supprimé ; dernière
 * version de sa famille (aucune version plus récente non supprimée) ; pour une
 * version, document d'origine non supprimé ; déposé depuis plus d'une heure
 * (l'extraction du dépôt, en arrière-plan, a eu lieu). Ni versions remplacées, ni
 * supprimées, ni autres formats.
 *
 * Marqueur sans migration : un document traité sans texte (PDF scanné sans couche
 * texte, PDF illisible, fichier introuvable) reçoit `fullText = ''` — il n'est
 * plus repris (pas de boucle) et la recherche ne le trouve pas par son contenu
 * (règle de la dernière version stricte). Écriture conditionnée à `fullText IS
 * NULL` : un texte écrit entre-temps par le dépôt n'est jamais écrasé.
 *
 * Stockage indisponible : un échec de téléchargement n'est marqué que si un autre
 * téléchargement du même passage a réussi (stockage joignable, fichier en cause) ;
 * trois échecs de suite sans aucune réussite arrêtent le passage sans rien marquer.
 * Ordre aléatoire : un fichier manquant ne bloque pas toujours la tête de file.
 *
 * Pas de quota de lectures IA : extraction locale (`readPdfText`), aucun modèle.
 */
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { downloadDocumentFile, readPdfText } from "@/lib/document-fulltext";

/** Documents tentés au plus par passage. */
export const TEXT_BACKFILL_BATCH_SIZE = 25;
/** Durée maximale d'un passage (la route a 300 s). */
export const TEXT_BACKFILL_MAX_DURATION_MS = 240_000;
/** Délai après le dépôt avant reprise (extraction du dépôt en arrière-plan). */
export const TEXT_BACKFILL_MIN_AGE_MS = 60 * 60 * 1000;
/** Échecs de téléchargement consécutifs, sans réussite, qui arrêtent le passage. */
export const TEXT_BACKFILL_STORAGE_FAILURE_LIMIT = 3;

export function textBackfillCandidatesSql(now: Date = new Date(), limit = TEXT_BACKFILL_BATCH_SIZE): Prisma.Sql {
  const cutoff = new Date(now.getTime() - TEXT_BACKFILL_MIN_AGE_MS);
  return Prisma.sql`
    SELECT d."id", d."storagePath"
    FROM "Document" d
    WHERE d."fullText" IS NULL
      AND d."mimeType" = 'application/pdf'
      AND d."storagePath" IS NOT NULL
      AND d."deletedAt" IS NULL
      AND d."createdAt" < ${cutoff}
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
  total: number;
  /** Texte extrait et enregistré. */
  extracted: number;
  /** PDF sans couche texte (scanné) : marqué traité. */
  empty: number;
  /** PDF illisible ou fichier introuvable : marqué traité, compté en échec. */
  failed: number;
  /** Non traités ce passage (stockage indisponible, durée atteinte, écrit entre-temps). */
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
  const candidates = await prisma.$queryRaw<Array<{ id: string; storagePath: string }>>(
    textBackfillCandidatesSql(options.now ?? new Date()),
  );
  const report: TextBackfillReport = { total: candidates.length, extracted: 0, empty: 0, failed: 0, skipped: 0, stoppedReason: null };

  let downloadSucceeded = false;
  let consecutiveDownloadFailures = 0;
  const unreadable: string[] = [];

  for (let i = 0; i < candidates.length; i++) {
    if (clock() - startedAt > TEXT_BACKFILL_MAX_DURATION_MS) {
      report.stoppedReason = "time-limit";
      report.skipped += candidates.length - i;
      break;
    }
    const doc = candidates[i];
    const file = await downloadDocumentFile(doc.storagePath);
    if (!file.ok) {
      if (file.reason === "not-configured") {
        report.stoppedReason = "storage-unavailable";
        report.skipped += candidates.length - i;
        break;
      }
      consecutiveDownloadFailures += 1;
      unreadable.push(doc.id);
      if (!downloadSucceeded && consecutiveDownloadFailures >= TEXT_BACKFILL_STORAGE_FAILURE_LIMIT) {
        report.stoppedReason = "storage-unavailable";
        report.skipped += candidates.length - i - 1;
        break;
      }
      continue;
    }
    downloadSucceeded = true;
    consecutiveDownloadFailures = 0;

    let text: string | null;
    try {
      text = await readPdfText(file.buffer);
    } catch {
      text = null;
    }
    const written = await store(doc.id, text ?? "");
    if (!written) report.skipped += 1;
    else if (text === null) report.failed += 1;
    else if (text === "") report.empty += 1;
    else report.extracted += 1;
  }

  // Fichiers non téléchargés : marqués seulement si le stockage a répondu ce passage.
  for (const id of unreadable) {
    if (downloadSucceeded && (await store(id, ""))) report.failed += 1;
    else report.skipped += 1;
  }
  return report;
}
