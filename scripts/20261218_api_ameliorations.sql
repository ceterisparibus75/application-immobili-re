-- API publique v1 : améliorations du 18/12/2026.
--
-- 1. "ApiKey"."readOnly"            : clé en lecture seule (toute écriture refusée, 403).
-- 2. "Webhook"."consecutiveFailures": essais de livraison échoués d'affilée ;
--    "Webhook"."disabledAt"          : date de la dernière désactivation ;
--    "Webhook"."disabledReason"      : motif (AUTO_FAILURES ou MANUAL).
--    Un webhook est désactivé automatiquement après 15 essais échoués d'affilée.
-- 3. Valeur 'WEBHOOK_DISABLED' du type "NotificationType" (notification des
--    administrateurs de la société quand un webhook est désactivé).
--
-- À exécuter dans Supabase › SQL Editor AVANT de déployer le code qui
-- l'utilise (routes /api/v1/*, écran Paramètres › Clés API et webhooks, tâche
-- /api/cron/webhook-deliveries) : Prisma lit toutes les colonnes de "ApiKey"
-- et de "Webhook". Il n'existe pas de base de développement : production
-- seulement.
--
-- Idempotent et additif : colonnes ajoutées seulement si absentes, avec une
-- valeur par défaut (aucune clé existante ne devient lecture seule, aucun
-- webhook existant n'est désactivé). Sans CONCURRENTLY.
--
-- ⚠️ ÉTAPE A : l'instruction ALTER TYPE … ADD VALUE s'exécute SEULE (ligne
-- sélectionnée, hors transaction), avant ou après l'étape B.

-- ─── ÉTAPE A (seule) ─────────────────────────────────────────────────────────
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'WEBHOOK_DISABLED';

-- ─── ÉTAPE B ─────────────────────────────────────────────────────────────────
BEGIN;

ALTER TABLE "ApiKey" ADD COLUMN IF NOT EXISTS "readOnly" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "Webhook" ADD COLUMN IF NOT EXISTS "consecutiveFailures" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Webhook" ADD COLUMN IF NOT EXISTS "disabledAt" TIMESTAMP(3);
ALTER TABLE "Webhook" ADD COLUMN IF NOT EXISTS "disabledReason" TEXT;

COMMIT;

-- ─── Contrôles ───────────────────────────────────────────────────────────────
-- Doit renvoyer une ligne :
-- SELECT enumlabel FROM pg_enum
-- WHERE enumtypid = '"NotificationType"'::regtype AND enumlabel = 'WEBHOOK_DISABLED';
--
-- Doit renvoyer 4 lignes :
-- SELECT table_name, column_name, data_type, column_default
-- FROM information_schema.columns
-- WHERE (table_name = 'ApiKey' AND column_name = 'readOnly')
--    OR (table_name = 'Webhook' AND column_name IN ('consecutiveFailures', 'disabledAt', 'disabledReason'));
