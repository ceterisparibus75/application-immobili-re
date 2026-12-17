/**
 * Sélection de la tâche horaire `/api/cron/ai-retry` (règles :
 * `src/lib/document-ai-retry.ts`). Requête SQL : la règle « dernière version
 * seule » (décision du 17/12/2026) compare les numéros de version de lignes
 * différentes, ce que les filtres Prisma ne savent pas exprimer.
 *
 * Retenus : documents en erreur, ou « pending » bloqués depuis plus de 30 minutes,
 * essayés moins de 3 fois, avec fichier lisible par l'IA, non supprimés ; pour une
 * version, document d'origine non supprimé (revue R15) ; et aucune version plus
 * récente non supprimée dans la même famille (décision A du 17/12/2026 : une
 * version remplacée n'est plus reprise, aucun quota consommé). Les moins essayés
 * d'abord, 20 par passage.
 */
import { Prisma } from "@/generated/prisma/client";
import {
  DOCUMENT_AI_MAX_ATTEMPTS,
  DOCUMENT_AI_RETRY_BATCH_SIZE,
  DOCUMENT_AI_RETRY_MIME_TYPES,
  aiPendingStaleCutoff,
} from "@/lib/document-ai-retry";

export function aiRetryCandidatesSql(now: Date = new Date()): Prisma.Sql {
  const cutoff = aiPendingStaleCutoff(now);
  return Prisma.sql`
    SELECT d."id"
    FROM "Document" d
    WHERE (
        d."aiStatus" = 'error'
        OR (d."aiStatus" = 'pending' AND d."createdAt" < ${cutoff}
            AND (d."aiLastErrorAt" IS NULL OR d."aiLastErrorAt" < ${cutoff}))
      )
      AND d."aiRetryCount" < ${DOCUMENT_AI_MAX_ATTEMPTS}
      AND d."storagePath" IS NOT NULL
      AND d."mimeType" IN (${Prisma.join(DOCUMENT_AI_RETRY_MIME_TYPES)})
      AND d."deletedAt" IS NULL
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
    ORDER BY d."aiRetryCount" ASC, d."aiLastErrorAt" ASC, d."id" ASC
    LIMIT ${DOCUMENT_AI_RETRY_BATCH_SIZE}
  `;
}
