-- Clauses particulières d'indexation du bail (idempotent).
--
-- * indexationUpOnly   : clause d'indexation à la hausse uniquement. Appliquée
--   si cochée, avec alerte juridique en bail commercial (réputée non écrite,
--   Cass. 3e civ. 14/01/2016 et 29/11/2018) ; ignorée en loi 1989.
-- * indexationFloorPct : plancher contractuel de variation par révision (%).
-- * indexationCapPct   : plafond contractuel de variation par révision (%).
--
-- Aucun backfill : les baux existants restent sans clause particulière.

ALTER TABLE "Lease" ADD COLUMN IF NOT EXISTS "indexationUpOnly" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Lease" ADD COLUMN IF NOT EXISTS "indexationFloorPct" DOUBLE PRECISION;
ALTER TABLE "Lease" ADD COLUMN IF NOT EXISTS "indexationCapPct" DOUBLE PRECISION;

-- Plancher ≤ plafond (contrôle également fait en Zod).
DO $$ BEGIN
    ALTER TABLE "Lease" ADD CONSTRAINT "Lease_indexation_floor_cap_check"
        CHECK ("indexationFloorPct" IS NULL OR "indexationCapPct" IS NULL OR "indexationFloorPct" <= "indexationCapPct");
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
