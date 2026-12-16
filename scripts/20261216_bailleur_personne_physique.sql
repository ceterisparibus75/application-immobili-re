-- Bailleur personne physique ou assimilé (décision du 16/12/2026, relecture
-- adverse A440).
--
-- À EXÉCUTER DANS LE SQL EDITOR DE SUPABASE AVANT LE DÉPLOIEMENT du commit
-- « reconduction tacite d'un bail vide de 3 ou 6 ans selon le bailleur » : le
-- code lit et écrit "Society"."naturalPersonLessor" (fiche des baux, alertes
-- d'échéance, récapitulatif, révisions, gel DPE, création des baux) et
-- échouerait sans elle.
--
-- Colonne : bailleur personne physique ou défini à l'article 13 de la loi
-- n° 89-462 du 6 juillet 1989 (art. 10 : reconduction et durée minimale d'un
-- bail vide de 3 ans, sinon 6 ans). Valeur initiale déduite de la forme
-- juridique : vraie pour PERSONNE_PHYSIQUE et EI, fausse sinon.
--
-- Additif et idempotent : la colonne et sa valeur initiale ne sont posées que
-- si la colonne manque ; un second passage ne réécrit aucune case modifiée
-- depuis sur la fiche de la société. Même contenu que la migration Prisma
-- 20261216340000_bailleur_personne_physique, qui sera alors sans effet.

SET lock_timeout = '5s';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_attribute
    WHERE attrelid = to_regclass('public."Society"')
      AND attname = 'naturalPersonLessor'
      AND NOT attisdropped
  ) THEN
    EXECUTE 'ALTER TABLE "Society" ADD COLUMN "naturalPersonLessor" BOOLEAN NOT NULL DEFAULT false';
    EXECUTE 'UPDATE "Society" SET "naturalPersonLessor" = true WHERE "legalForm" IN (''PERSONNE_PHYSIQUE'', ''EI'')';
  END IF;
END
$$;

RESET lock_timeout;

-- Vérifications (lecture seule).
-- 1. La colonne attendue : boolean, NOT NULL, défaut false.
SELECT column_name, data_type, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'Society' AND column_name = 'naturalPersonLessor';

-- 2. Répartition par forme juridique : seules PERSONNE_PHYSIQUE et EI sont
--    cochées après un premier passage.
SELECT "legalForm", "naturalPersonLessor", COUNT(*) AS societes
FROM "Society"
GROUP BY "legalForm", "naturalPersonLessor"
ORDER BY "legalForm", "naturalPersonLessor";

-- 3. SCI bailleresses de baux d'habitation vides de moins de 6 ans : à cocher
--    sur la fiche de la société si elles sont définies à l'article 13 (ex. SCI
--    familiale) ; sinon leurs reconductions tacites sont désormais de 6 ans.
SELECT s.id, s.name, COUNT(l.id) AS baux_vides_moins_de_6_ans
FROM "Society" s
JOIN "Lease" l ON l."societyId" = s.id
WHERE s."legalForm" = 'SCI'
  AND s."naturalPersonLessor" = false
  AND l."deletedAt" IS NULL
  AND l."status" <> 'RESILIE'
  AND l."leaseType" IN ('HABITATION', 'ANAH', 'MIXTE', 'GLISSANT')
  AND l."durationMonths" < 72
GROUP BY s.id, s.name
ORDER BY s.name;
