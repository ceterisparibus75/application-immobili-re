-- API publique v1 réservée à l'offre Enterprise (décision A247, 17/12/2026).
--
-- Crée les tables :
--   - "ApiKey"          : clés d'accès par société (empreinte SHA-256 seulement,
--                         jamais la clé en clair), date de dernière utilisation,
--                         révocation, auteur ;
--   - "Webhook"         : abonnements aux événements (URL HTTPS, événements,
--                         secret de signature chiffré, état actif) ;
--   - "WebhookDelivery" : journal des livraisons, nouveaux essais limités.
--
-- À exécuter dans Supabase › SQL Editor AVANT de déployer le code qui
-- l'utilise (routes /api/v1/*, écran Paramètres › Clés API et webhooks,
-- tâche /api/cron/webhook-deliveries). Il n'existe pas de base de
-- développement : production seulement.
--
-- Idempotent et additif : aucune table existante n'est modifiée ; chaque objet
-- n'est créé que s'il est absent. Sans CONCURRENTLY (les tables sont neuves et
-- le SQL Editor exécute dans une transaction).
--
-- Production au 17/12/2026 (lecture seule) : 6 sociétés, 2 abonnements
-- Enterprise actifs ; aucune des trois tables n'existe.

BEGIN;

-- 1. Type énuméré du statut de livraison
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'WebhookDeliveryStatus') THEN
    CREATE TYPE "WebhookDeliveryStatus" AS ENUM ('PENDING', 'SUCCEEDED', 'FAILED');
  END IF;
END $$;

-- 2. Clés API
CREATE TABLE IF NOT EXISTS "ApiKey" (
  "id"          TEXT         NOT NULL,
  "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "societyId"   TEXT         NOT NULL,
  "name"        TEXT         NOT NULL,
  "prefix"      TEXT         NOT NULL,
  "keyHash"     TEXT         NOT NULL,
  "lastUsedAt"  TIMESTAMP(3),
  "revokedAt"   TIMESTAMP(3),
  "createdById" TEXT,
  "revokedById" TEXT,
  CONSTRAINT "ApiKey_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "ApiKey_prefix_key" ON "ApiKey" ("prefix");
CREATE UNIQUE INDEX IF NOT EXISTS "ApiKey_keyHash_key" ON "ApiKey" ("keyHash");
CREATE INDEX IF NOT EXISTS "ApiKey_societyId_revokedAt_idx" ON "ApiKey" ("societyId", "revokedAt");

-- 3. Webhooks
CREATE TABLE IF NOT EXISTS "Webhook" (
  "id"              TEXT         NOT NULL,
  "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"       TIMESTAMP(3) NOT NULL,
  "societyId"       TEXT         NOT NULL,
  "url"             TEXT         NOT NULL,
  "events"          TEXT[]       NOT NULL DEFAULT ARRAY[]::TEXT[],
  "secretEncrypted" TEXT         NOT NULL,
  "isActive"        BOOLEAN      NOT NULL DEFAULT true,
  "createdById"     TEXT,
  "apiKeyId"        TEXT,
  CONSTRAINT "Webhook_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "Webhook_societyId_isActive_idx" ON "Webhook" ("societyId", "isActive");

-- 4. Journal des livraisons
CREATE TABLE IF NOT EXISTS "WebhookDelivery" (
  "id"             TEXT                    NOT NULL,
  "createdAt"      TIMESTAMP(3)            NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"      TIMESTAMP(3)            NOT NULL,
  "societyId"      TEXT                    NOT NULL,
  "webhookId"      TEXT                    NOT NULL,
  "eventId"        TEXT                    NOT NULL,
  "event"          TEXT                    NOT NULL,
  "payload"        JSONB                   NOT NULL,
  "status"         "WebhookDeliveryStatus" NOT NULL DEFAULT 'PENDING',
  "attempts"       INTEGER                 NOT NULL DEFAULT 0,
  "nextAttemptAt"  TIMESTAMP(3),
  "lastAttemptAt"  TIMESTAMP(3),
  "deliveredAt"    TIMESTAMP(3),
  "responseStatus" INTEGER,
  "lastError"      TEXT,
  CONSTRAINT "WebhookDelivery_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "WebhookDelivery_status_nextAttemptAt_idx" ON "WebhookDelivery" ("status", "nextAttemptAt");
CREATE INDEX IF NOT EXISTS "WebhookDelivery_webhookId_createdAt_idx" ON "WebhookDelivery" ("webhookId", "createdAt");
CREATE INDEX IF NOT EXISTS "WebhookDelivery_societyId_createdAt_idx" ON "WebhookDelivery" ("societyId", "createdAt");

-- 5. Clés étrangères (créées seulement si absentes)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ApiKey_societyId_fkey') THEN
    ALTER TABLE "ApiKey" ADD CONSTRAINT "ApiKey_societyId_fkey"
      FOREIGN KEY ("societyId") REFERENCES "Society"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ApiKey_createdById_fkey') THEN
    ALTER TABLE "ApiKey" ADD CONSTRAINT "ApiKey_createdById_fkey"
      FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ApiKey_revokedById_fkey') THEN
    ALTER TABLE "ApiKey" ADD CONSTRAINT "ApiKey_revokedById_fkey"
      FOREIGN KEY ("revokedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Webhook_societyId_fkey') THEN
    ALTER TABLE "Webhook" ADD CONSTRAINT "Webhook_societyId_fkey"
      FOREIGN KEY ("societyId") REFERENCES "Society"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Webhook_createdById_fkey') THEN
    ALTER TABLE "Webhook" ADD CONSTRAINT "Webhook_createdById_fkey"
      FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Webhook_apiKeyId_fkey') THEN
    ALTER TABLE "Webhook" ADD CONSTRAINT "Webhook_apiKeyId_fkey"
      FOREIGN KEY ("apiKeyId") REFERENCES "ApiKey"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'WebhookDelivery_societyId_fkey') THEN
    ALTER TABLE "WebhookDelivery" ADD CONSTRAINT "WebhookDelivery_societyId_fkey"
      FOREIGN KEY ("societyId") REFERENCES "Society"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'WebhookDelivery_webhookId_fkey') THEN
    ALTER TABLE "WebhookDelivery" ADD CONSTRAINT "WebhookDelivery_webhookId_fkey"
      FOREIGN KEY ("webhookId") REFERENCES "Webhook"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- 6. RLS activée sans politique, comme les autres tables publiques : l'API
--    Supabase (anon / authenticated) n'y a aucun accès ; seule l'application
--    (Prisma, rôle propriétaire) lit et écrit.
ALTER TABLE "ApiKey" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Webhook" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "WebhookDelivery" ENABLE ROW LEVEL SECURITY;

COMMIT;

-- Contrôle après exécution (3 lignes attendues) :
-- SELECT table_name FROM information_schema.tables
-- WHERE table_schema = 'public' AND table_name IN ('ApiKey', 'Webhook', 'WebhookDelivery');
