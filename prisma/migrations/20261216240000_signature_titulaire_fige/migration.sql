-- Titulaire du bail figé dans la demande de signature (audit du 16/12/2026, A434).
-- Équivalent idempotent de scripts/20261216_signature_titulaire_fige.sql.
-- Colonne nullable sans valeur par défaut ni clé étrangère : ajout instantané
-- (catalogue seulement), aucune réécriture de la table. Aucune donnée n'est
-- modifiée : les demandes existantes gardent tenantId nul et l'archivage
-- consulte alors l'historique des titulaires du bail (classement nominatif
-- suspendu en cas de changement postérieur à l'envoi).
--
-- Suivi des relectures DocuSign (audit A558, ajouté avant tout passage en
-- production) : "statusCheckFailures" (entier, défaut 0 — valeur par défaut
-- constante, ajout sans réécriture de la table depuis PostgreSQL 11) et
-- "statusCheckNextAt" (date nullable). "statusUnavailableSince" (date nullable,
-- décision du 17/12/2026 : début d'une panne générale de DocuSign pour la
-- demande, avis après 3 jours d'envoi incertain bloqué) et "blockedNoticeSentAt"
-- (date nullable, relecture R15 : dernier avis émis pour la demande, une fois par panne).
SET lock_timeout = '5s';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'SignatureRequest'
      AND column_name = 'tenantId'
  ) THEN
    ALTER TABLE "SignatureRequest" ADD COLUMN "tenantId" TEXT;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'SignatureRequest'
      AND column_name = 'statusCheckFailures'
  ) THEN
    ALTER TABLE "SignatureRequest" ADD COLUMN "statusCheckFailures" INTEGER NOT NULL DEFAULT 0;
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'SignatureRequest'
      AND column_name = 'statusCheckNextAt'
  ) THEN
    ALTER TABLE "SignatureRequest" ADD COLUMN "statusCheckNextAt" TIMESTAMP(3);
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'SignatureRequest'
      AND column_name = 'statusUnavailableSince'
  ) THEN
    ALTER TABLE "SignatureRequest" ADD COLUMN "statusUnavailableSince" TIMESTAMP(3);
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'SignatureRequest'
      AND column_name = 'blockedNoticeSentAt'
  ) THEN
    ALTER TABLE "SignatureRequest" ADD COLUMN "blockedNoticeSentAt" TIMESTAMP(3);
  END IF;
END $$;

RESET lock_timeout;
