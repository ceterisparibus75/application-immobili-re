-- Ligne FEC figée à la clôture (audit externe du 16/12/2026, A297).
-- Équivalent idempotent de la partie 1 de scripts/20261216_comptabilite_fec.sql.
-- Colonne nullable sans valeur par défaut : ajout instantané (catalogue
-- seulement), aucune réécriture de la table. Aucune donnée n'est modifiée :
-- les exercices déjà clos sont figés par « Reprendre la clôture » (application).
SET lock_timeout = '5s';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'JournalEntryLine'
      AND column_name = 'fecFrozenRow'
  ) THEN
    ALTER TABLE "JournalEntryLine" ADD COLUMN "fecFrozenRow" TEXT;
  END IF;
END $$;

RESET lock_timeout;
