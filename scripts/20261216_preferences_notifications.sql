-- ============================================================================
-- Préférences de notification (décision du 16/12/2026, audit A497).
-- MIGRATION-GATED : la partie 1 doit être appliquée AVANT le déploiement du
-- code (Prisma lit toutes les colonnes de "User" : sans elles, connexion et
-- pages en échec). La migration Prisma
-- prisma/migrations/20261216350000_preferences_notifications fait la même
-- chose au build Vercel (`prisma migrate deploy`) ; ce script sert à
-- l'appliquer à la main avant, et à contrôler.
--
-- Partie 1 — structure (idempotente, additive)
-- Partie 2 — contrôle en LECTURE SEULE
-- Aucune reprise de données : préférences absentes = tout activé, résumé
-- hebdomadaire désactivé (comportement d'avant le correctif).
-- ============================================================================

-- ─── Partie 1 — structure ───────────────────────────────────────────────────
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

-- ─── Partie 2 — contrôle (lecture seule) ────────────────────────────────────
-- Attendu : 4 lignes.
SELECT column_name, data_type, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = current_schema()
  AND table_name = 'User'
  AND column_name IN ('notificationPreferences', 'weeklyDigestEnabled', 'weeklyDigestWeek', 'weeklyDigestLastSentAt')
ORDER BY column_name;

-- Attendu après déploiement : 0 préférence et 0 résumé hebdomadaire tant que
-- personne n'a rien réglé.
SELECT
  count(*) FILTER (WHERE "notificationPreferences" IS NOT NULL) AS avec_preferences,
  count(*) FILTER (WHERE "weeklyDigestEnabled") AS resume_hebdomadaire
FROM "User";
