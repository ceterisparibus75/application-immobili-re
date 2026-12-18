-- Compte collectif des comptes auxiliaires (décision du 16/12/2026, audit A390).
-- Équivalent idempotent de scripts/20261216_compte_collectif_auxiliaire.sql.
-- Colonne nullable sans valeur par défaut : ajout instantané (catalogue
-- seulement), aucune réécriture de la table. Aucune donnée n'est modifiée : les
-- comptes existants se rattachent depuis le plan comptable (application).
SET lock_timeout = '5s';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'AccountingAccount'
      AND column_name = 'collectiveAccountCode'
  ) THEN
    ALTER TABLE "AccountingAccount" ADD COLUMN "collectiveAccountCode" TEXT;
  END IF;
END $$;

RESET lock_timeout;
