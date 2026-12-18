-- Parcours de sortie d'une immobilisation (cession ou mise au rebut),
-- décision du 16/12/2026 « Créer le parcours ».
-- Script équivalent à la migration Prisma
-- prisma/migrations/20261216270000_immobilisation_sortie/migration.sql
-- (appliquée par le build : prisma migrate deploy). À exécuter dans
-- Supabase › SQL Editor seulement si la migration doit être passée à la main
-- AVANT le déploiement ; idempotent, rejouable.
--
-- Ajouts seulement : un type énuméré, sept colonnes NULLABLES sans valeur par
-- défaut (ajout instantané, catalogue seulement, aucune réécriture de la
-- table), trois index et trois clés étrangères vers "JournalEntry"
-- (ON DELETE SET NULL). Aucune donnée existante n'est modifiée : les actifs
-- déjà sortis (statut DISPOSED / ARCHIVED sans date) restent tels quels.
--
-- Verrous : "FixedAsset" est une petite table (quelques lignes par société) ;
-- la création des index (non CONCURRENTLY, interdit dans un bloc DO) et des
-- clés étrangères (validation sur des colonnes toutes NULL) dure quelques
-- millisecondes. La clé étrangère prend un verrou SHARE ROW EXCLUSIVE sur
-- "JournalEntry" le temps de sa création : lock_timeout de 5 s, la migration
-- échoue plutôt que d'attendre ; elle est listée dans FAILED_CANDIDATES de
-- scripts/prisma-migrate-safe.sh et se rejoue sans risque (tests du catalogue).
SET lock_timeout = '5s';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_type t
    JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE t.typname = 'FixedAssetDisposalReason' AND n.nspname = current_schema()
  ) THEN
    CREATE TYPE "FixedAssetDisposalReason" AS ENUM ('SALE', 'SCRAP');
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'FixedAsset' AND column_name = 'disposalDate'
  ) THEN
    ALTER TABLE "FixedAsset" ADD COLUMN "disposalDate" TIMESTAMP(3);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'FixedAsset' AND column_name = 'disposalReason'
  ) THEN
    ALTER TABLE "FixedAsset" ADD COLUMN "disposalReason" "FixedAssetDisposalReason";
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'FixedAsset' AND column_name = 'disposalPrice'
  ) THEN
    ALTER TABLE "FixedAsset" ADD COLUMN "disposalPrice" DOUBLE PRECISION;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'FixedAsset' AND column_name = 'disposalComment'
  ) THEN
    ALTER TABLE "FixedAsset" ADD COLUMN "disposalComment" TEXT;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'FixedAsset' AND column_name = 'disposalDepreciationEntryId'
  ) THEN
    ALTER TABLE "FixedAsset" ADD COLUMN "disposalDepreciationEntryId" TEXT;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'FixedAsset' AND column_name = 'disposalEntryId'
  ) THEN
    ALTER TABLE "FixedAsset" ADD COLUMN "disposalEntryId" TEXT;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'FixedAsset' AND column_name = 'disposalSaleEntryId'
  ) THEN
    ALTER TABLE "FixedAsset" ADD COLUMN "disposalSaleEntryId" TEXT;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = current_schema() AND indexname = 'FixedAsset_disposalDepreciationEntryId_idx'
  ) THEN
    CREATE INDEX "FixedAsset_disposalDepreciationEntryId_idx" ON "FixedAsset" ("disposalDepreciationEntryId");
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = current_schema() AND indexname = 'FixedAsset_disposalEntryId_idx'
  ) THEN
    CREATE INDEX "FixedAsset_disposalEntryId_idx" ON "FixedAsset" ("disposalEntryId");
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = current_schema() AND indexname = 'FixedAsset_disposalSaleEntryId_idx'
  ) THEN
    CREATE INDEX "FixedAsset_disposalSaleEntryId_idx" ON "FixedAsset" ("disposalSaleEntryId");
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'FixedAsset_disposalDepreciationEntryId_fkey'
      AND conrelid = format('%I.%I', current_schema(), 'FixedAsset')::regclass
  ) THEN
    ALTER TABLE "FixedAsset" ADD CONSTRAINT "FixedAsset_disposalDepreciationEntryId_fkey"
      FOREIGN KEY ("disposalDepreciationEntryId") REFERENCES "JournalEntry"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'FixedAsset_disposalEntryId_fkey'
      AND conrelid = format('%I.%I', current_schema(), 'FixedAsset')::regclass
  ) THEN
    ALTER TABLE "FixedAsset" ADD CONSTRAINT "FixedAsset_disposalEntryId_fkey"
      FOREIGN KEY ("disposalEntryId") REFERENCES "JournalEntry"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'FixedAsset_disposalSaleEntryId_fkey'
      AND conrelid = format('%I.%I', current_schema(), 'FixedAsset')::regclass
  ) THEN
    ALTER TABLE "FixedAsset" ADD CONSTRAINT "FixedAsset_disposalSaleEntryId_fkey"
      FOREIGN KEY ("disposalSaleEntryId") REFERENCES "JournalEntry"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

RESET lock_timeout;

-- Contrôle (lecture seule) après exécution : sept colonnes attendues.
-- SELECT column_name, data_type FROM information_schema.columns
-- WHERE table_schema = current_schema() AND table_name = 'FixedAsset' AND column_name LIKE 'disposal%'
-- ORDER BY column_name;
