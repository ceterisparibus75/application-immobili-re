-- Bailleur personne physique ou assimilé (décision du 16/12/2026, relecture
-- adverse A440).
--
-- À EXÉCUTER DANS LE SQL EDITOR DE SUPABASE AVANT LE DÉPLOIEMENT du commit
-- « reconduction tacite d'un bail vide de 3 ou 6 ans selon le bailleur » : le
-- code lit et écrit "Society"."naturalPersonLessor" (fiche des baux, alertes
-- d'échéance, récapitulatif, révisions, gel DPE, création des baux) et
-- échouerait sans elle.
--
-- Colonne "Lease"."isFurnished" (même décision) : colocation et sous-location,
-- logement meublé (true) ou vide (false) ; NULL = inconnu, valeur de tous les
-- baux existants (aucune devinette) — requête 4 ci-dessous.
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

-- Colocation et sous-location : case « Logement meublé » du bail (décision du
-- 16/12/2026). NULL = inconnu (tous les baux existants) : ancienne règle +
-- avertissement jusqu'à ce que la case soit complétée. Aucune valeur posée.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_attribute
    WHERE attrelid = to_regclass('public."Lease"')
      AND attname = 'isFurnished'
      AND NOT attisdropped
  ) THEN
    EXECUTE 'ALTER TABLE "Lease" ADD COLUMN "isFurnished" BOOLEAN';
  END IF;
END
$$;

-- Réglages de l'application, clé-valeur (relectures adverses R20 et R21) :
-- table "AppSetting". Première valeur : "sublease_late_penalty_cutover", mise en
-- ligne de la règle « pas de majoration de retard pour une sous-location »
-- (art. 8 de la loi du 6 juillet 1989), borne de la seule reconnaissance sans
-- motif d'une majoration déjà versée. Elle n'est PAS posée ici (le script passe
-- avant le déploiement, parfois des heures plus tôt) : l'application l'insère
-- une seule fois, au premier affichage d'une fiche de sous-location (ou au
-- premier recalcul de son dépôt) en production (INSERT … ON CONFLICT DO
-- NOTHING), et ne la réécrit jamais.
-- Table nouvelle, créée seulement si elle manque ; RLS activée comme les autres
-- tables (aucun accès par l'API Supabase).
DO $$
BEGIN
  IF to_regclass('public."AppSetting"') IS NULL THEN
    EXECUTE 'CREATE TABLE "AppSetting" (
        "key" TEXT NOT NULL,
        "value" TEXT NOT NULL,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "AppSetting_pkey" PRIMARY KEY ("key")
    )';
    EXECUTE 'ALTER TABLE "AppSetting" ENABLE ROW LEVEL SECURITY';
  END IF;
END
$$;

RESET lock_timeout;

-- Vérifications (lecture seule).
-- 1. Les colonnes attendues : "Society"."naturalPersonLessor" boolean NOT NULL,
--    défaut false ; "Lease"."isFurnished" boolean, NULL autorisé, sans défaut.
SELECT table_name, column_name, data_type, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = 'public'
  AND ((table_name = 'Society' AND column_name = 'naturalPersonLessor')
    OR (table_name = 'Lease' AND column_name = 'isFurnished'))
ORDER BY table_name;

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
  AND (l."leaseType" IN ('HABITATION', 'ANAH', 'MIXTE', 'GLISSANT')
    OR (l."leaseType" IN ('COLOCATION', 'SOUS_LOCATION') AND l."isFurnished" = false))
  AND l."durationMonths" < 72
GROUP BY s.id, s.name
ORDER BY s.name;

-- 4. Colocations et sous-locations à compléter : case « Logement meublé » non
--    renseignée (ancienne règle + avertissement en attendant). À compléter sur
--    la page de modification de chaque bail.
SELECT s.name AS societe, l.id AS bail, l."leaseNumber", l."leaseType", l."startDate", l."durationMonths"
FROM "Lease" l
JOIN "Society" s ON s.id = l."societyId"
WHERE l."leaseType" IN ('COLOCATION', 'SOUS_LOCATION')
  AND l."isFurnished" IS NULL
  AND l."deletedAt" IS NULL
  AND l."status" <> 'RESILIE'
ORDER BY s.name, l."startDate";

-- 5. Table de réglages "AppSetting" : présente, RLS activée (relrowsecurity = true),
--    aucune ligne avant la mise en ligne ; la ligne 'sublease_late_penalty_cutover'
--    apparaît au premier affichage d'une fiche de sous-location en production.
SELECT relname, relrowsecurity
FROM pg_class
WHERE relname = 'AppSetting' AND relkind = 'r';
SELECT "key", "value", "createdAt" FROM "AppSetting" ORDER BY "key";
