-- Revue de sécurité du 20/12/2026 : changement d'IBAN différé de 48 h.
-- Équivalent idempotent de scripts/20261220_changement_iban_differe.sql.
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
