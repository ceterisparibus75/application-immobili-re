-- MIGRATION-GATED : à exécuter dans Supabase › SQL Editor (production) AVANT le
-- déploiement du code de la branche securite/jetons-donnees-confidentielles.
-- Même contenu que la migration Prisma
-- 20261220120000_ia_societe_accord_iban_usufruitier (idempotent, rejouable).
-- Prisma lit toutes les colonnes de Society et de Proprietaire : sans ce script,
-- toute lecture de ces tables échoue après le déploiement.
SET lock_timeout = '5s';

-- Interrupteur « intelligence artificielle » par société (décision du 20/12/2026).
-- BOOLEAN NOT NULL DEFAULT true : ajout instantané (défaut constant, catalogue
-- seulement, PostgreSQL 11+), comportement inchangé pour les sociétés existantes.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_attribute
    WHERE attrelid = to_regclass('"Society"')
      AND attname = 'aiEnabled'
      AND NOT attisdropped
  ) THEN
    ALTER TABLE "Society" ADD COLUMN "aiEnabled" BOOLEAN NOT NULL DEFAULT true;
  END IF;
END $$;

-- Accord de l'usufruitier pour l'impression de son IBAN sur les factures des
-- locataires (option b, décision du 20/12/2026). Nullable sans défaut : NULL =
-- pas d'accord, les factures portent le RIB de la société.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_attribute
    WHERE attrelid = to_regclass('"Proprietaire"')
      AND attname = 'invoiceIbanConsentAt'
      AND NOT attisdropped
  ) THEN
    ALTER TABLE "Proprietaire" ADD COLUMN "invoiceIbanConsentAt" TIMESTAMP(3);
  END IF;
END $$;

RESET lock_timeout;

-- Vérification (lecture seule) : deux lignes attendues.
SELECT table_name, column_name, data_type, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = current_schema()
  AND ((table_name = 'Society' AND column_name = 'aiEnabled')
    OR (table_name = 'Proprietaire' AND column_name = 'invoiceIbanConsentAt'));
