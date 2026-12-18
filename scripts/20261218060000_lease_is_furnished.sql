-- A598 : une version déjà appliquée de 20261216340000 ne portait
-- que sur le bailleur. Ne jamais compter sur le rejeu de cette migration.
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE public."Lease" ADD COLUMN IF NOT EXISTS "isFurnished" BOOLEAN;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid = 'public."Lease"'::regclass
      AND attname = 'isFurnished' AND NOT attisdropped
      AND atttypid = 'boolean'::regtype AND NOT attnotnull
  ) THEN
    RAISE EXCEPTION 'Lease.isFurnished doit être un booléen nullable';
  END IF;
END $$;
COMMIT;
