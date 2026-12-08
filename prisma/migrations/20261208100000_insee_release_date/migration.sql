-- Indices INSEE : date de parution réelle et date de modification a posteriori de la valeur.
-- Idempotent : peut être rejouée sans effet de bord.

ALTER TABLE "InseeIndex" ADD COLUMN IF NOT EXISTS "releasedAt" TIMESTAMP(3);
ALTER TABLE "InseeIndex" ADD COLUMN IF NOT EXISTS "valueChangedAt" TIMESTAMP(3);

-- Backfill : releasedAt = publishedAt (date de première synchronisation), uniquement lorsque
-- cette date est plausible pour une parution : après la fin du trimestre et au plus 60 jours
-- après la date de parution forfaitaire (fin de trimestre + 20 j IRL / + 80 j ILC, ILAT, ICC).
-- Les observations importées tardivement (historique) restent à NULL et utilisent le délai
-- forfaitaire : sinon un indice de 2019 synchronisé en 2026 serait considéré comme non paru
-- avant 2026.
UPDATE "InseeIndex"
SET "releasedAt" = "publishedAt"
WHERE "releasedAt" IS NULL
  AND "publishedAt" IS NOT NULL
  AND "quarter" BETWEEN 1 AND 4
  AND "publishedAt" >= (make_date("year", "quarter" * 3, 1) + INTERVAL '1 month')
  AND "publishedAt" <= (
    make_date("year", "quarter" * 3, 1) + INTERVAL '1 month' - INTERVAL '1 day'
    + (CASE WHEN "indexType" = 'IRL' THEN 20 ELSE 80 END + 60) * INTERVAL '1 day'
  );
