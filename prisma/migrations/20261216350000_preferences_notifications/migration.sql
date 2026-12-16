-- Préférences de notification (décision du 16/12/2026, audit A497).
-- Équivalent idempotent de la partie 1 de scripts/20261216_preferences_notifications.sql.
-- Colonnes de "User" : nullables, ou booléen avec défaut constant (PostgreSQL 11+ :
-- ajout instantané, catalogue seulement, aucune réécriture de la table).
-- Aucune donnée modifiée : absence de préférences = tout activé (comportement d'avant).
-- Migration listée dans FAILED_CANDIDATES de scripts/prisma-migrate-safe.sh.
SET lock_timeout = '5s';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'User' AND column_name = 'notificationPreferences'
  ) THEN
    ALTER TABLE "User" ADD COLUMN "notificationPreferences" JSONB;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'User' AND column_name = 'weeklyDigestEnabled'
  ) THEN
    ALTER TABLE "User" ADD COLUMN "weeklyDigestEnabled" BOOLEAN NOT NULL DEFAULT false;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'User' AND column_name = 'weeklyDigestWeek'
  ) THEN
    ALTER TABLE "User" ADD COLUMN "weeklyDigestWeek" TEXT;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'User' AND column_name = 'weeklyDigestLastSentAt'
  ) THEN
    ALTER TABLE "User" ADD COLUMN "weeklyDigestLastSentAt" TIMESTAMP(3);
  END IF;
END $$;

RESET lock_timeout;
