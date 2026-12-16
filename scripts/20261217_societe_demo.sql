-- Société de démonstration dédiée (audit A264, décision du propriétaire du 17/12/2026).
--
-- À EXÉCUTER DANS LE SQL EDITOR DE SUPABASE (production ziehiuvtskzategrhqgs,
-- il n'y a pas de base de développement) AVANT LE DÉPLOIEMENT du commit
-- « Démonstration : société de démonstration dédiée ». Le client Prisma lit la
-- colonne "isDemo" à chaque lecture de "Society" (connexion, sélecteur de
-- société, tâches planifiées) : sans elle, l'application échouerait.
--
-- Additif et idempotent (IF NOT EXISTS) : peut être relancé sans effet.
-- Aucune société existante n'est modifiée : toutes gardent "isDemo" = false.
-- Le rattrapage de l'ancienne démonstration chargée dans une société réelle
-- est un script séparé, à décider : scripts/20261217_rattrapage_demo.sql.

-- 1. Colonne
ALTER TABLE "Society" ADD COLUMN IF NOT EXISTS "isDemo" BOOLEAN NOT NULL DEFAULT false;

-- 2. Une seule société de démonstration par utilisateur (propriétaire).
--    Deux clics simultanés sur « Explorer une démo » ne peuvent pas en créer deux.
CREATE UNIQUE INDEX IF NOT EXISTS "Society_ownerId_demo_unique"
  ON "Society" ("ownerId")
  WHERE "isDemo" = true;

-- 3. Vérification : la colonne, l'index, et aucune société marquée démo.
SELECT column_name, data_type, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'Society' AND column_name = 'isDemo';

SELECT indexname, indexdef
FROM pg_indexes
WHERE schemaname = 'public' AND tablename = 'Society' AND indexname = 'Society_ownerId_demo_unique';

SELECT COUNT(*) AS societes_demo FROM "Society" WHERE "isDemo" = true;
