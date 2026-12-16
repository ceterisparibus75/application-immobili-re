-- ============================================================================
-- Rattrapage des évolutions de schéma passées par scripts SQL (audit A293,
-- 16/12/2026).
--
-- Contexte : entre le 14 et le 18/12/2026, plusieurs évolutions du schéma
-- ont été appliquées en production par des scripts `scripts/*.sql` exécutés
-- dans Supabase › SQL Editor, sans migration Prisma. Une base construite à
-- neuf par `prisma migrate deploy` (reprise après incident, CI, nouvel
-- environnement) n'avait donc pas 108 colonnes, dont 6 tables entières
-- (ApiKey, InvoiceNumberSequence, RgpdStorageDeletion,
-- SupplierInboundAttachment, Webhook, WebhookDelivery).
--
-- Contenu généré par `prisma migrate diff` (base PostgreSQL locale jetable
-- construite par les 46 migrations précédentes → prisma/schema.prisma), puis
-- rendu idempotent à la main.
--
-- ⚠️ Cette migration est exécutée par le build Vercel
-- (`scripts/prisma-migrate-safe.sh` → `prisma migrate deploy`) contre la base
-- de PRODUCTION, qui a déjà tout reçu par les scripts SQL. Elle doit y être
-- SANS EFFET et sans verrou sur les tables existantes :
--   * chaque ordre portant sur une table, un index ou un type est précédé d'un
--     contrôle du catalogue (pg_attribute, pg_attrdef, pg_class, pg_enum,
--     pg_constraint, to_regclass / to_regtype) et n'est exécuté (EXECUTE) que
--     si l'objet manque. Un simple « IF NOT EXISTS » ne suffit pas :
--     `ALTER TABLE … ADD COLUMN IF NOT EXISTS` et `CREATE INDEX IF NOT EXISTS`
--     prennent un verrou sur la table avant de constater que l'objet existe
--     (ACCESS EXCLUSIVE pour ALTER TABLE) ;
--   * lock_timeout de 5 s : si un ordre devait réellement s'exécuter et
--     attendre un verrou, il échoue au lieu de bloquer l'application (la
--     migration est rejouable : voir scripts/prisma-migrate-safe.sh) ;
--   * Prisma 7.10 n'exécute PAS la migration dans une transaction unique
--     (constaté) : une migration interrompue laisse ce qui a été fait ; d'où
--     l'idempotence complète. Aucune valeur d'énumération ajoutée ici n'est
--     utilisée dans cette migration ;
--   * aucune suppression de colonne, de table ni de donnée, aucune réécriture
--     de données. Seules opérations non purement additives, toutes
--     conditionnelles et sans effet sur une base déjà à jour :
--       - suppression de l'index global "Lease_leaseNumber_key" s'il existe
--         (remplacé par l'index par société ; déjà fait en production par
--         scripts/20261217_rattrapage_numerotation_baux.sql) ;
--       - SignatureRequest.envelopeId rendu facultatif s'il ne l'est pas
--         (scripts/20261216_signature_suivi_enveloppes.sql) ;
--       - renommage de l'index InvoiceGenerationExclusion tronqué à 63
--         caractères vers le nom attendu par Prisma, seulement si l'ancien nom
--         existe et le nouveau non (seul ordre attendu en production) ;
--   * RLS activée sur les 6 tables créées si elle ne l'est pas (la production
--     l'a sur toutes ses tables ; les politiques par société restent dans
--     prisma/migration-rls-tenant-policies-2026-04-26.sql).
--
-- Toute nouvelle évolution de schéma passée par script SQL doit désormais
-- être ajoutée en migration Prisma idempotente dans le même commit (CLAUDE.md,
-- « Évolutions de schéma : script SQL ET migration Prisma »).
-- ============================================================================

SET lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- Énumérations : nouveaux types
-- ---------------------------------------------------------------------------
DO $$ BEGIN
  IF to_regtype('"FixedRateMode"') IS NULL THEN
    CREATE TYPE "FixedRateMode" AS ENUM ('PAR_REVISION', 'PAR_AN');
  END IF;
  IF to_regtype('"SupplierInboundAttachmentStatus"') IS NULL THEN
    CREATE TYPE "SupplierInboundAttachmentStatus" AS ENUM ('RECEIVED', 'PROCESSING', 'IMPORTED', 'ERROR', 'IGNORED');
  END IF;
  IF to_regtype('"WebhookDeliveryStatus"') IS NULL THEN
    CREATE TYPE "WebhookDeliveryStatus" AS ENUM ('PENDING', 'SUCCEEDED', 'FAILED');
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- Énumérations : nouvelles valeurs (ajoutées seulement si absentes de pg_enum)
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('BuildingType', 'HABITATION'),
      ('BuildingType', 'MAISON'),
      ('ChargeStatementDeliveryStatus', 'SENDING'),
      ('EmailDeliveryProofStatus', 'SENDING'),
      ('InvoiceType', 'DEPOT_DE_GARANTIE'),
      ('LegalForm', 'ASSOCIATION'),
      ('LegalForm', 'FONDATION'),
      ('LegalForm', 'FONDS_DOTATION'),
      ('LegalForm', 'MUTUELLE'),
      ('LegalForm', 'SYNDICAT'),
      ('LegalForm', 'SCOP'),
      ('LegalForm', 'SCIC'),
      ('LegalForm', 'GIP'),
      ('LegalForm', 'EPIC'),
      ('LegalForm', 'EPA'),
      ('LegalForm', 'SEM'),
      ('LegalForm', 'SPL'),
      ('LegalForm', 'COLLECTIVITE'),
      ('LegalForm', 'CHAMBRE_CONSULAIRE'),
      ('LotType', 'MAISON'),
      ('LotType', 'STUDIO'),
      ('NotificationType', 'DOCUMENT_RECEIVED'),
      ('NotificationType', 'WEBHOOK_DISABLED'),
      ('SignatureStatus', 'CREATING'),
      ('SignatureStatus', 'FAILED')
    ) AS v(typ, val)
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_enum e
      WHERE e.enumtypid = to_regtype(quote_ident(r.typ)) AND e.enumlabel = r.val
    ) THEN
      EXECUTE format('ALTER TYPE %I ADD VALUE IF NOT EXISTS %L', r.typ, r.val);
    END IF;
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- Colonnes ajoutées à des tables existantes (seulement si absentes)
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('AccountReview', 'reviewedFingerprint', 'JSONB'),
      ('BankAccount', 'syncResumeDateFrom', 'TEXT'),
      ('BankAccount', 'syncResumeOffset', 'INTEGER'),
      ('Candidate', 'convertedAt', 'TIMESTAMP(3)'),
      ('Candidate', 'convertedTenantId', 'TEXT'),
      ('Document', 'aiLastErrorAt', 'TIMESTAMP(3)'),
      ('Document', 'aiRetryCount', 'INTEGER NOT NULL DEFAULT 0'),
      ('Document', 'fullText', 'TEXT'),
      ('Document', 'userTags', 'TEXT[]'),
      ('Document', 'versionNumber', 'INTEGER NOT NULL DEFAULT 1'),
      ('Document', 'versionOf', 'TEXT'),
      ('Invoice', 'buildingId', 'TEXT'),
      ('Invoice', 'einvoicePaymentReportAttempts', 'INTEGER NOT NULL DEFAULT 0'),
      ('Invoice', 'einvoicePaymentReportError', 'TEXT'),
      ('Invoice', 'einvoicePaymentReportNextAt', 'TIMESTAMP(3)'),
      ('Invoice', 'einvoicePaymentReportedAt', 'TIMESTAMP(3)'),
      ('Invoice', 'note', 'TEXT'),
      ('Lease', 'fixedRateMode', '"FixedRateMode" NOT NULL DEFAULT ''PAR_REVISION'''),
      ('SignatureRequest', 'sendError', 'TEXT'),
      ('SignatureRequest', 'signedDocumentAttempts', 'INTEGER NOT NULL DEFAULT 0'),
      ('SignatureRequest', 'signedDocumentError', 'TEXT'),
      ('SignatureRequest', 'signedDocumentId', 'TEXT'),
      ('SignatureRequest', 'statusEventAt', 'TIMESTAMP(3)'),
      ('Society', 'creditNoteNumberYear', 'INTEGER NOT NULL DEFAULT 0'),
      ('Society', 'isDemo', 'BOOLEAN NOT NULL DEFAULT false'),
      ('Society', 'nextCreditNoteNumber', 'INTEGER NOT NULL DEFAULT 0'),
      ('TenantBalanceAdjustment', 'isReconciled', 'BOOLEAN NOT NULL DEFAULT false'),
      ('TenantBalanceAdjustment', 'reconciledAt', 'TIMESTAMP(3)'),
      ('TenantBalanceAdjustment', 'reconciledBankTransactionId', 'TEXT'),
      ('UserSociety', 'invitationError', 'TEXT'),
      ('UserSociety', 'invitationSentAt', 'TIMESTAMP(3)')
    ) AS v(tab, col, def)
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_attribute a
      WHERE a.attrelid = to_regclass(quote_ident(r.tab)) AND a.attname = r.col
        AND a.attnum > 0 AND NOT a.attisdropped
    ) THEN
      EXECUTE format('ALTER TABLE %I ADD COLUMN IF NOT EXISTS %I %s', r.tab, r.col, r.def);
    END IF;
  END LOOP;
END $$;

-- SignatureRequest.envelopeId facultatif (seulement s'il est encore NOT NULL).
DO $$ BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_attribute a
    WHERE a.attrelid = to_regclass('"SignatureRequest"') AND a.attname = 'envelopeId'
      AND a.attnotnull AND NOT a.attisdropped
  ) THEN
    EXECUTE 'ALTER TABLE "SignatureRequest" ALTER COLUMN "envelopeId" DROP NOT NULL';
  END IF;
END $$;

-- JournalEntry.updatedAt : la migration 20261007120000_accounting_integrity_fixes
-- a posé DEFAULT CURRENT_TIMESTAMP ; le schéma le déclare désormais
-- (@default(now()) @updatedAt) au lieu de le retirer. Posé seulement si la
-- colonne n'a aucun défaut (pg_attrdef).
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_attrdef d
    JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
    WHERE d.adrelid = to_regclass('"JournalEntry"') AND a.attname = 'updatedAt'
  ) THEN
    EXECUTE 'ALTER TABLE "JournalEntry" ALTER COLUMN "updatedAt" SET DEFAULT CURRENT_TIMESTAMP';
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- Nouvelles tables (créées seulement si absentes)
-- ---------------------------------------------------------------------------
DO $$ BEGIN
  IF to_regclass('"InvoiceNumberSequence"') IS NULL THEN
    CREATE TABLE "InvoiceNumberSequence" (
        "id" TEXT NOT NULL,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL,
        "societyId" TEXT NOT NULL,
        "series" TEXT NOT NULL,
        "year" INTEGER NOT NULL,
        "lastValue" INTEGER NOT NULL DEFAULT 0,

        CONSTRAINT "InvoiceNumberSequence_pkey" PRIMARY KEY ("id")
    );
  END IF;

  IF to_regclass('"RgpdStorageDeletion"') IS NULL THEN
    CREATE TABLE "RgpdStorageDeletion" (
        "id" TEXT NOT NULL,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL,
        "storagePath" TEXT NOT NULL,
        "societyId" TEXT,
        "tenantId" TEXT,
        "gdprRequestId" TEXT,
        "attempts" INTEGER NOT NULL DEFAULT 0,
        "lastAttemptAt" TIMESTAMP(3),
        "lastError" TEXT,

        CONSTRAINT "RgpdStorageDeletion_pkey" PRIMARY KEY ("id")
    );
  END IF;

  IF to_regclass('"SupplierInboundAttachment"') IS NULL THEN
    CREATE TABLE "SupplierInboundAttachment" (
        "id" TEXT NOT NULL,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL,
        "societyId" TEXT NOT NULL,
        "provider" TEXT NOT NULL DEFAULT 'resend',
        "emailId" TEXT NOT NULL,
        "attachmentKey" TEXT NOT NULL,
        "position" INTEGER NOT NULL,
        "fileName" TEXT NOT NULL,
        "contentType" TEXT,
        "inboxEmail" TEXT NOT NULL,
        "senderEmail" TEXT,
        "emailSubject" TEXT,
        "emailReceivedAt" TIMESTAMP(3),
        "status" "SupplierInboundAttachmentStatus" NOT NULL DEFAULT 'RECEIVED',
        "attempts" INTEGER NOT NULL DEFAULT 0,
        "lastAttemptAt" TIMESTAMP(3),
        "lastError" TEXT,
        "storagePath" TEXT,
        "supplierInvoiceId" TEXT,
        "importedAt" TIMESTAMP(3),

        CONSTRAINT "SupplierInboundAttachment_pkey" PRIMARY KEY ("id")
    );
  END IF;

  IF to_regclass('"ApiKey"') IS NULL THEN
    CREATE TABLE "ApiKey" (
        "id" TEXT NOT NULL,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "societyId" TEXT NOT NULL,
        "name" TEXT NOT NULL,
        "prefix" TEXT NOT NULL,
        "keyHash" TEXT NOT NULL,
        "lastUsedAt" TIMESTAMP(3),
        "revokedAt" TIMESTAMP(3),
        "createdById" TEXT,
        "revokedById" TEXT,
        "readOnly" BOOLEAN NOT NULL DEFAULT false,

        CONSTRAINT "ApiKey_pkey" PRIMARY KEY ("id")
    );
  END IF;

  IF to_regclass('"Webhook"') IS NULL THEN
    CREATE TABLE "Webhook" (
        "id" TEXT NOT NULL,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL,
        "societyId" TEXT NOT NULL,
        "url" TEXT NOT NULL,
        "events" TEXT[],
        "secretEncrypted" TEXT NOT NULL,
        "isActive" BOOLEAN NOT NULL DEFAULT true,
        "createdById" TEXT,
        "apiKeyId" TEXT,
        "consecutiveFailures" INTEGER NOT NULL DEFAULT 0,
        "disabledAt" TIMESTAMP(3),
        "disabledReason" TEXT,

        CONSTRAINT "Webhook_pkey" PRIMARY KEY ("id")
    );
  END IF;

  IF to_regclass('"WebhookDelivery"') IS NULL THEN
    CREATE TABLE "WebhookDelivery" (
        "id" TEXT NOT NULL,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL,
        "societyId" TEXT NOT NULL,
        "webhookId" TEXT NOT NULL,
        "eventId" TEXT NOT NULL,
        "event" TEXT NOT NULL,
        "payload" JSONB NOT NULL,
        "status" "WebhookDeliveryStatus" NOT NULL DEFAULT 'PENDING',
        "attempts" INTEGER NOT NULL DEFAULT 0,
        "nextAttemptAt" TIMESTAMP(3),
        "lastAttemptAt" TIMESTAMP(3),
        "deliveredAt" TIMESTAMP(3),
        "responseStatus" INTEGER,
        "lastError" TEXT,

        CONSTRAINT "WebhookDelivery_pkey" PRIMARY KEY ("id")
    );
  END IF;
END $$;

-- RLS sur les 6 nouvelles tables (seulement si elle n'est pas déjà activée).
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['InvoiceNumberSequence', 'RgpdStorageDeletion', 'SupplierInboundAttachment', 'ApiKey', 'Webhook', 'WebhookDelivery']
  LOOP
    IF NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = to_regclass(quote_ident(t))) THEN
      EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    END IF;
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- Index (chacun créé seulement si aucun objet de ce nom n'existe)
-- ---------------------------------------------------------------------------
-- Numéro de bail unique par société (et non plus sur toute la base).
DO $$ BEGIN
  IF to_regclass('"Lease_leaseNumber_key"') IS NOT NULL THEN
    EXECUTE 'DROP INDEX "Lease_leaseNumber_key"';
  END IF;
END $$;

DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('Lease_societyId_leaseNumber_key', 'CREATE UNIQUE INDEX IF NOT EXISTS "Lease_societyId_leaseNumber_key" ON "Lease"("societyId", "leaseNumber")'),
      ('InvoiceNumberSequence_societyId_series_year_key', 'CREATE UNIQUE INDEX IF NOT EXISTS "InvoiceNumberSequence_societyId_series_year_key" ON "InvoiceNumberSequence"("societyId", "series", "year")'),
      ('RgpdStorageDeletion_storagePath_key', 'CREATE UNIQUE INDEX IF NOT EXISTS "RgpdStorageDeletion_storagePath_key" ON "RgpdStorageDeletion"("storagePath")'),
      ('RgpdStorageDeletion_gdprRequestId_idx', 'CREATE INDEX IF NOT EXISTS "RgpdStorageDeletion_gdprRequestId_idx" ON "RgpdStorageDeletion"("gdprRequestId")'),
      ('RgpdStorageDeletion_lastAttemptAt_idx', 'CREATE INDEX IF NOT EXISTS "RgpdStorageDeletion_lastAttemptAt_idx" ON "RgpdStorageDeletion"("lastAttemptAt")'),
      ('SupplierInboundAttachment_supplierInvoiceId_key', 'CREATE UNIQUE INDEX IF NOT EXISTS "SupplierInboundAttachment_supplierInvoiceId_key" ON "SupplierInboundAttachment"("supplierInvoiceId")'),
      ('SupplierInboundAttachment_societyId_status_idx', 'CREATE INDEX IF NOT EXISTS "SupplierInboundAttachment_societyId_status_idx" ON "SupplierInboundAttachment"("societyId", "status")'),
      ('SupplierInboundAttachment_status_lastAttemptAt_idx', 'CREATE INDEX IF NOT EXISTS "SupplierInboundAttachment_status_lastAttemptAt_idx" ON "SupplierInboundAttachment"("status", "lastAttemptAt")'),
      ('SupplierInboundAttachment_societyId_provider_emailId_attach_key', 'CREATE UNIQUE INDEX IF NOT EXISTS "SupplierInboundAttachment_societyId_provider_emailId_attach_key" ON "SupplierInboundAttachment"("societyId", "provider", "emailId", "attachmentKey")'),
      ('ApiKey_prefix_key', 'CREATE UNIQUE INDEX IF NOT EXISTS "ApiKey_prefix_key" ON "ApiKey"("prefix")'),
      ('ApiKey_keyHash_key', 'CREATE UNIQUE INDEX IF NOT EXISTS "ApiKey_keyHash_key" ON "ApiKey"("keyHash")'),
      ('ApiKey_societyId_revokedAt_idx', 'CREATE INDEX IF NOT EXISTS "ApiKey_societyId_revokedAt_idx" ON "ApiKey"("societyId", "revokedAt")'),
      ('Webhook_societyId_isActive_idx', 'CREATE INDEX IF NOT EXISTS "Webhook_societyId_isActive_idx" ON "Webhook"("societyId", "isActive")'),
      ('WebhookDelivery_status_nextAttemptAt_idx', 'CREATE INDEX IF NOT EXISTS "WebhookDelivery_status_nextAttemptAt_idx" ON "WebhookDelivery"("status", "nextAttemptAt")'),
      ('WebhookDelivery_webhookId_createdAt_idx', 'CREATE INDEX IF NOT EXISTS "WebhookDelivery_webhookId_createdAt_idx" ON "WebhookDelivery"("webhookId", "createdAt")'),
      ('WebhookDelivery_societyId_createdAt_idx', 'CREATE INDEX IF NOT EXISTS "WebhookDelivery_societyId_createdAt_idx" ON "WebhookDelivery"("societyId", "createdAt")'),
      ('ChargeStatementDeliveryEvent_deliveryId_providerEventId_key', 'CREATE UNIQUE INDEX IF NOT EXISTS "ChargeStatementDeliveryEvent_deliveryId_providerEventId_key" ON "ChargeStatementDeliveryEvent"("deliveryId", "providerEventId")'),
      ('Document_versionOf_idx', 'CREATE INDEX IF NOT EXISTS "Document_versionOf_idx" ON "Document"("versionOf")'),
      ('Document_versionOf_versionNumber_key', 'CREATE UNIQUE INDEX IF NOT EXISTS "Document_versionOf_versionNumber_key" ON "Document"("versionOf", "versionNumber")'),
      ('Invoice_buildingId_idx', 'CREATE INDEX IF NOT EXISTS "Invoice_buildingId_idx" ON "Invoice"("buildingId")'),
      ('TenantBalanceAdjustment_societyId_isReconciled_idx', 'CREATE INDEX IF NOT EXISTS "TenantBalanceAdjustment_societyId_isReconciled_idx" ON "TenantBalanceAdjustment"("societyId", "isReconciled")')
    ) AS v(nom, ddl)
  LOOP
    IF to_regclass(quote_ident(r.nom)) IS NULL THEN
      EXECUTE r.ddl;
    END IF;
  END LOOP;
END $$;

-- Nom tronqué par PostgreSQL (63 caractères) dans la migration
-- 20260506182000_add_invoice_generation_exclusions ; Prisma attend le nom
-- abrégé « …_pe_key ». Renommé seulement si l'ancien existe et le nouveau non.
DO $$ BEGIN
  IF to_regclass('"InvoiceGenerationExclusion_societyId_leaseId_periodStart_period"') IS NOT NULL
     AND to_regclass('"InvoiceGenerationExclusion_societyId_leaseId_periodStart_pe_key"') IS NULL THEN
    ALTER INDEX "InvoiceGenerationExclusion_societyId_leaseId_periodStart_period"
      RENAME TO "InvoiceGenerationExclusion_societyId_leaseId_periodStart_pe_key";
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- Clés étrangères (créées seulement si la contrainte du même nom est absente)
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('InvoiceNumberSequence', 'InvoiceNumberSequence_societyId_fkey', 'FOREIGN KEY ("societyId") REFERENCES "Society"("id") ON DELETE CASCADE ON UPDATE CASCADE'),
      ('Invoice', 'Invoice_buildingId_fkey', 'FOREIGN KEY ("buildingId") REFERENCES "Building"("id") ON DELETE SET NULL ON UPDATE CASCADE'),
      ('Document', 'Document_versionOf_fkey', 'FOREIGN KEY ("versionOf") REFERENCES "Document"("id") ON DELETE SET NULL ON UPDATE CASCADE'),
      ('SupplierInboundAttachment', 'SupplierInboundAttachment_societyId_fkey', 'FOREIGN KEY ("societyId") REFERENCES "Society"("id") ON DELETE CASCADE ON UPDATE CASCADE'),
      ('SupplierInboundAttachment', 'SupplierInboundAttachment_supplierInvoiceId_fkey', 'FOREIGN KEY ("supplierInvoiceId") REFERENCES "SupplierInvoice"("id") ON DELETE SET NULL ON UPDATE CASCADE'),
      ('ApiKey', 'ApiKey_societyId_fkey', 'FOREIGN KEY ("societyId") REFERENCES "Society"("id") ON DELETE CASCADE ON UPDATE CASCADE'),
      ('ApiKey', 'ApiKey_createdById_fkey', 'FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE'),
      ('ApiKey', 'ApiKey_revokedById_fkey', 'FOREIGN KEY ("revokedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE'),
      ('Webhook', 'Webhook_societyId_fkey', 'FOREIGN KEY ("societyId") REFERENCES "Society"("id") ON DELETE CASCADE ON UPDATE CASCADE'),
      ('Webhook', 'Webhook_createdById_fkey', 'FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE'),
      ('Webhook', 'Webhook_apiKeyId_fkey', 'FOREIGN KEY ("apiKeyId") REFERENCES "ApiKey"("id") ON DELETE SET NULL ON UPDATE CASCADE'),
      ('WebhookDelivery', 'WebhookDelivery_societyId_fkey', 'FOREIGN KEY ("societyId") REFERENCES "Society"("id") ON DELETE CASCADE ON UPDATE CASCADE'),
      ('WebhookDelivery', 'WebhookDelivery_webhookId_fkey', 'FOREIGN KEY ("webhookId") REFERENCES "Webhook"("id") ON DELETE CASCADE ON UPDATE CASCADE')
    ) AS v(tab, nom, def)
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint k
      WHERE k.conname = r.nom AND k.conrelid = to_regclass(quote_ident(r.tab))
    ) THEN
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I %s', r.tab, r.nom, r.def);
    END IF;
  END LOOP;
END $$;
