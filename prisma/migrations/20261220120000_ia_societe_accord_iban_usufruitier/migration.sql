-- Revue de sécurité du 20/12/2026 : interrupteur IA par société et accord de
-- l'usufruitier pour son IBAN. Équivalent idempotent de
-- scripts/20261220_ia_societe_accord_iban_usufruitier.sql.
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
