-- Application du taux d'indexation fixe choisie par bail (audit Codex A194, décision du 17/12/2026).
--
-- À EXÉCUTER DANS LE SQL EDITOR DE SUPABASE (production ; il n'y a pas de base
-- de développement) AVANT LE DÉPLOIEMENT des commits « Bail : mode
-- d'application du taux fixe » (schéma) et « Révision à taux fixe : mode par
-- bail ». Sans la colonne, toute lecture d'un bail par Prisma échouerait.
--
-- Additif et idempotent : le type n'est créé que s'il n'existe pas, la colonne
-- est ajoutée avec IF NOT EXISTS. Valeur par défaut PAR_REVISION = règle que le
-- moteur de révision applique aujourd'hui : aucun loyer déjà proposé ou facturé
-- ne change pour les baux existants. Aucun CONCURRENTLY.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'FixedRateMode') THEN
    CREATE TYPE "FixedRateMode" AS ENUM ('PAR_REVISION', 'PAR_AN');
  END IF;
END
$$;

ALTER TABLE "Lease"
  ADD COLUMN IF NOT EXISTS "fixedRateMode" "FixedRateMode" NOT NULL DEFAULT 'PAR_REVISION';

-- Vérification : tous les baux sont en PAR_REVISION juste après le script.
SELECT "fixedRateMode", count(*) FROM "Lease" GROUP BY "fixedRateMode";
