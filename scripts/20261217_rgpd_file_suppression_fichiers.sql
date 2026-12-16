-- RGPD : file persistante des fichiers restant à supprimer du Storage après une
-- anonymisation (audit du 17/12/2026, A252).
--
-- Avant : les références des fichiers étaient effacées en base PUIS les fichiers
-- supprimés du Storage ; un échec du Storage laissait des fichiers orphelins
-- (pièce d'identité, attestations…) sans aucune trace pour les reprendre, et la
-- demande d'effacement était quand même marquée « Traité ».
-- Désormais : les chemins sont inscrits dans "RgpdStorageDeletion" dans la même
-- transaction que l'effacement en base ; une ligne disparaît quand le fichier
-- est supprimé ; le cron hebdomadaire /api/cron/data-retention-cleanup reprend
-- les lignes restantes. Une demande dont des fichiers restent à supprimer a le
-- statut "files_pending" (colonne texte existante, aucun changement).
--
-- À exécuter dans Supabase › SQL Editor (projet ziehiuvtskzategrhqgs) AVANT de
-- déployer le code. Production seulement (pas de base de développement).
-- Additif et idempotent ; aucune donnée existante modifiée.

CREATE TABLE IF NOT EXISTS "RgpdStorageDeletion" (
  "id"            TEXT         NOT NULL,
  "createdAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"     TIMESTAMP(3) NOT NULL,
  "storagePath"   TEXT         NOT NULL,
  "societyId"     TEXT,
  "tenantId"      TEXT,
  "gdprRequestId" TEXT,
  "attempts"      INTEGER      NOT NULL DEFAULT 0,
  "lastAttemptAt" TIMESTAMP(3),
  "lastError"     TEXT,
  CONSTRAINT "RgpdStorageDeletion_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "RgpdStorageDeletion_storagePath_key" ON "RgpdStorageDeletion"("storagePath");
CREATE INDEX IF NOT EXISTS "RgpdStorageDeletion_gdprRequestId_idx" ON "RgpdStorageDeletion"("gdprRequestId");
CREATE INDEX IF NOT EXISTS "RgpdStorageDeletion_lastAttemptAt_idx" ON "RgpdStorageDeletion"("lastAttemptAt");

-- Table interne au serveur (Prisma, rôle propriétaire) : aucun accès par l'API
-- Supabase publique.
ALTER TABLE "RgpdStorageDeletion" ENABLE ROW LEVEL SECURITY;

-- Contrôle : la table et ses 4 index doivent apparaître.
SELECT indexname FROM pg_indexes WHERE tablename = 'RgpdStorageDeletion' ORDER BY indexname;
