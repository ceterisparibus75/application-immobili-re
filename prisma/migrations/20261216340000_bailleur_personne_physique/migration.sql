-- ============================================================================
-- Bailleur personne physique ou assimilé (décision du 16/12/2026, relecture
-- adverse A440).
--
-- Colonne "Society"."naturalPersonLessor" : bailleur personne physique ou
-- défini à l'article 13 de la loi n° 89-462 du 6 juillet 1989. Elle fixe la
-- durée de la reconduction tacite d'un bail d'habitation vide et sa durée
-- initiale minimale (art. 10 : 3 ans, sinon 6 ans pour un bailleur personne
-- morale).
--
-- Valeur initiale déduite de la forme juridique : vraie pour PERSONNE_PHYSIQUE
-- et EI, fausse sinon (SCI, SARL, SAS…). Modifiable ensuite sur la fiche de la
-- société (SCI familiale à cocher à la main).
--
-- Colonne "Lease"."isFurnished" (même décision) : colocation et sous-location,
-- logement meublé (true) ou vide (false) ; NULL = inconnu, valeur de tous les
-- baux existants (aucune devinette).
--
-- Équivalent pour le SQL Editor de Supabase, à exécuter AVANT le déploiement :
-- scripts/20261216_bailleur_personne_physique.sql.
--
-- Idempotente : la colonne n'est ajoutée (et la valeur initiale posée) que si
-- elle manque, après contrôle du catalogue — un « ADD COLUMN IF NOT EXISTS »
-- prendrait un verrou ACCESS EXCLUSIVE sur "Society" même quand la colonne
-- existe déjà. Sur une base qui a reçu le script, la migration est sans effet
-- et ne réécrit aucune case modifiée depuis. lock_timeout de 5 s : un ordre
-- qui attendrait un verrou échoue au lieu de bloquer l'application ; la
-- migration est rejouable (FAILED_CANDIDATES de scripts/prisma-migrate-safe.sh).
-- ============================================================================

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
