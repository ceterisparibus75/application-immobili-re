-- Ligne FEC figée à la clôture (audit externe du 16/12/2026, A297).
-- Équivalent idempotent de la partie 1 de scripts/20261216_comptabilite_fec.sql.
-- Colonne nullable sans valeur par défaut : ajout instantané (catalogue
-- seulement), aucune réécriture de la table. Aucune donnée n'est modifiée :
-- les exercices déjà clos sont figés par « Reprendre la clôture » (application).
-- Index unique partiel ("fiscalYearId", "fecEcritureNum") WHERE numéro non nul
-- (relecture du chantier) : un numéro FEC ne peut exister deux fois dans un
-- exercice.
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

-- Unicité du numéro FEC dans un exercice (relecture du chantier, point 9) :
-- index unique PARTIEL, les écritures non numérotées (NULL) n'y figurent pas.
-- Production au 16/12/2026 : 0 doublon. Construction non CONCURRENTLY, dans
-- un bloc DO (CREATE INDEX CONCURRENTLY y est interdit) : écritures de la
-- table bloquées le temps de la construction, quelques secondes. Prisma
-- n'enveloppe pas la migration dans une transaction : l'atomicité vient du
-- bloc DO lui-même (une instruction, donc une transaction implicite : le
-- contrôle des doublons et la création réussissent ou échouent ensemble),
-- l'idempotence des tests IF NOT EXISTS (un rejeu après échec reprend là où
-- la migration s'est arrêtée ; migration listée dans FAILED_CANDIDATES de
-- scripts/prisma-migrate-safe.sh). Un doublon existant fait échouer la
-- création avec un message explicite (rien n'est modifié).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = current_schema()
      AND indexname = 'JournalEntry_fiscalYearId_fecEcritureNum_key'
  ) THEN
    IF EXISTS (
      SELECT 1 FROM "JournalEntry"
      WHERE "fecEcritureNum" IS NOT NULL
      GROUP BY "fiscalYearId", "fecEcritureNum"
      HAVING COUNT(*) > 1
    ) THEN
      RAISE EXCEPTION 'Numéros FEC en double dans un exercice : corrigez-les (requête 2.3 de scripts/20261216_comptabilite_fec.sql) avant de créer l''index unique.';
    END IF;
    CREATE UNIQUE INDEX "JournalEntry_fiscalYearId_fecEcritureNum_key"
      ON "JournalEntry" ("fiscalYearId", "fecEcritureNum")
      WHERE "fecEcritureNum" IS NOT NULL;
  END IF;
END $$;

RESET lock_timeout;
