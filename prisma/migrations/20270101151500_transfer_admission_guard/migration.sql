-- Préserver le verrou de vidange déjà posé lors de la reprise.
-- Une contrainte homonyme différente doit interrompre la migration.
DO $guard$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_constraint
      WHERE conrelid = 'public."TransferFile"'::regclass
        AND conname = 'mg92_admissions_fermees') THEN
    ALTER TABLE public."TransferFile"
      ADD CONSTRAINT mg92_admissions_fermees
      CHECK (coalesce("documentId", '') <> '' AND coalesce("sourceRevision", '') <> '');
  END IF;
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_constraint
      WHERE conrelid = 'public."TransferFile"'::regclass
        AND conname = 'mg92_admissions_fermees' AND contype = 'c'
        AND convalidated AND NOT connoinherit
        AND pg_catalog.pg_get_expr(conbin, conrelid) =
          $expr$((COALESCE("documentId", ''::text) <> ''::text) AND (COALESCE("sourceRevision", ''::text) <> ''::text))$expr$) THEN
    RAISE EXCEPTION 'TransferFile admission guard mismatch';
  END IF;
END $guard$;
