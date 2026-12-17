-- Plan choisi à l'inscription, honoré par l'essai de la première société
-- (décision du 17/12/2026). Idempotent : rejeu sans erreur.
ALTER TABLE "User"
  ADD COLUMN IF NOT EXISTS "trialPlan" TEXT;
