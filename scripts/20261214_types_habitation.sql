-- Types de patrimoine résidentiels (14/12/2026).
--
-- Ajoute les valeurs HABITATION et MAISON au type d'immeuble, MAISON et
-- STUDIO au type de lot. Idempotent (IF NOT EXISTS) et additif.
--
-- À exécuter dans Supabase › SQL Editor AVANT de déployer le code qui
-- propose ces types. Chaque ADD VALUE est une instruction seule, hors
-- transaction (PostgreSQL refuse d'utiliser une valeur d'enum ajoutée dans
-- la même transaction).

ALTER TYPE "BuildingType" ADD VALUE IF NOT EXISTS 'HABITATION';
ALTER TYPE "BuildingType" ADD VALUE IF NOT EXISTS 'MAISON';
ALTER TYPE "LotType" ADD VALUE IF NOT EXISTS 'MAISON';
ALTER TYPE "LotType" ADD VALUE IF NOT EXISTS 'STUDIO';

-- Contrôle :
-- SELECT enum_range(NULL::"BuildingType"), enum_range(NULL::"LotType");
