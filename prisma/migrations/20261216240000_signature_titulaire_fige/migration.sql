-- Titulaire du bail figé dans la demande de signature (audit du 16/12/2026, A434).
-- Équivalent idempotent de scripts/20261216_signature_titulaire_fige.sql.
-- Colonne nullable sans valeur par défaut ni clé étrangère : ajout instantané
-- (catalogue seulement), aucune réécriture de la table. Aucune donnée n'est
-- modifiée : les demandes existantes gardent tenantId nul et l'archivage
-- consulte alors l'historique des titulaires du bail (classement nominatif
-- suspendu en cas de changement postérieur à l'envoi).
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

RESET lock_timeout;
