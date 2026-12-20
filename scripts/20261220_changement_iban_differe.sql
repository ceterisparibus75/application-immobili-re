-- MIGRATION-GATED : à exécuter dans Supabase › SQL Editor (production) AVANT le
-- déploiement du changement d'IBAN différé (branche securite/protection-iban).
-- Même contenu que la migration Prisma 20261220140000_changement_iban_differe
-- (idempotent, rejouable). Prisma lit toutes les colonnes de Society et de
-- Proprietaire : sans ce script, toute lecture de ces tables échoue après le déploiement.
SET lock_timeout = '5s';

-- Changement de coordonnées bancaires en attente (48 h, annulable) sur Society et
-- Proprietaire. Colonnes nullables sans défaut : ajout instantané, aucune réécriture.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_attribute
    WHERE attrelid = to_regclass('"Society"')
      AND attname = 'pendingIbanEncrypted'
      AND NOT attisdropped
  ) THEN
    ALTER TABLE "Society" ADD COLUMN "pendingIbanEncrypted" TEXT;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_attribute
    WHERE attrelid = to_regclass('"Society"')
      AND attname = 'pendingBicEncrypted'
      AND NOT attisdropped
  ) THEN
    ALTER TABLE "Society" ADD COLUMN "pendingBicEncrypted" TEXT;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_attribute
    WHERE attrelid = to_regclass('"Society"')
      AND attname = 'pendingBankEffectiveAt'
      AND NOT attisdropped
  ) THEN
    ALTER TABLE "Society" ADD COLUMN "pendingBankEffectiveAt" TIMESTAMP(3);
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_attribute
    WHERE attrelid = to_regclass('"Society"')
      AND attname = 'pendingBankRequestedBy'
      AND NOT attisdropped
  ) THEN
    ALTER TABLE "Society" ADD COLUMN "pendingBankRequestedBy" TEXT;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_attribute
    WHERE attrelid = to_regclass('"Society"')
      AND attname = 'pendingBankAlertSentAt'
      AND NOT attisdropped
  ) THEN
    ALTER TABLE "Society" ADD COLUMN "pendingBankAlertSentAt" TIMESTAMP(3);
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_attribute
    WHERE attrelid = to_regclass('"Proprietaire"')
      AND attname = 'pendingIbanEncrypted'
      AND NOT attisdropped
  ) THEN
    ALTER TABLE "Proprietaire" ADD COLUMN "pendingIbanEncrypted" TEXT;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_attribute
    WHERE attrelid = to_regclass('"Proprietaire"')
      AND attname = 'pendingBicEncrypted'
      AND NOT attisdropped
  ) THEN
    ALTER TABLE "Proprietaire" ADD COLUMN "pendingBicEncrypted" TEXT;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_attribute
    WHERE attrelid = to_regclass('"Proprietaire"')
      AND attname = 'pendingBankEffectiveAt'
      AND NOT attisdropped
  ) THEN
    ALTER TABLE "Proprietaire" ADD COLUMN "pendingBankEffectiveAt" TIMESTAMP(3);
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_attribute
    WHERE attrelid = to_regclass('"Proprietaire"')
      AND attname = 'pendingBankRequestedBy'
      AND NOT attisdropped
  ) THEN
    ALTER TABLE "Proprietaire" ADD COLUMN "pendingBankRequestedBy" TEXT;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_attribute
    WHERE attrelid = to_regclass('"Proprietaire"')
      AND attname = 'pendingBankAlertSentAt'
      AND NOT attisdropped
  ) THEN
    ALTER TABLE "Proprietaire" ADD COLUMN "pendingBankAlertSentAt" TIMESTAMP(3);
  END IF;
END $$;

RESET lock_timeout;

-- Vérification (lecture seule) : dix lignes attendues.
SELECT table_name, column_name, data_type, is_nullable
FROM information_schema.columns
WHERE table_schema = current_schema()
  AND table_name IN ('Society', 'Proprietaire')
  AND column_name IN ('pendingIbanEncrypted', 'pendingBicEncrypted', 'pendingBankEffectiveAt', 'pendingBankRequestedBy', 'pendingBankAlertSentAt')
ORDER BY table_name, column_name;
