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
-- SANS EFFET :
--   * types : CREATE TYPE dans un bloc DO … EXCEPTION WHEN duplicate_object ;
--   * valeurs d'énumération : ADD VALUE IF NOT EXISTS (PostgreSQL ≥ 12 accepte
--     ADD VALUE dans une transaction ; aucune valeur ajoutée ici n'est utilisée
--     dans cette même migration) ;
--   * tables, colonnes, index : IF NOT EXISTS ;
--   * clés étrangères : créées seulement si la contrainte du même nom n'existe
--     pas (pg_constraint) ;
--   * aucune suppression de colonne, de table ni de donnée, aucune réécriture
--     de données. Seules opérations non purement additives, toutes
--     conditionnelles et sans effet sur une base déjà à jour :
--       - DROP INDEX IF EXISTS "Lease_leaseNumber_key" (index global remplacé
--         par l'index par société, déjà fait en production par
--         scripts/20261217_rattrapage_numerotation_baux.sql) ;
--       - SignatureRequest.envelopeId rendu facultatif (DROP NOT NULL, sans
--         effet si la colonne l'est déjà — scripts/20261216_signature_suivi_enveloppes.sql) ;
--       - renommage de l'index InvoiceGenerationExclusion tronqué à 63
--         caractères vers le nom attendu par Prisma, seulement si l'ancien nom
--         existe et le nouveau non.
--
-- Toute nouvelle évolution de schéma passée par script SQL doit désormais
-- être ajoutée en migration Prisma idempotente dans le même commit (CLAUDE.md,
-- « Évolutions de schéma : script SQL ET migration Prisma »).
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Énumérations : nouveaux types
-- ---------------------------------------------------------------------------
DO $$ BEGIN
  CREATE TYPE "FixedRateMode" AS ENUM ('PAR_REVISION', 'PAR_AN');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "SupplierInboundAttachmentStatus" AS ENUM ('RECEIVED', 'PROCESSING', 'IMPORTED', 'ERROR', 'IGNORED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "WebhookDeliveryStatus" AS ENUM ('PENDING', 'SUCCEEDED', 'FAILED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- ---------------------------------------------------------------------------
-- Énumérations : nouvelles valeurs
-- ---------------------------------------------------------------------------
ALTER TYPE "BuildingType" ADD VALUE IF NOT EXISTS 'HABITATION';
ALTER TYPE "BuildingType" ADD VALUE IF NOT EXISTS 'MAISON';

ALTER TYPE "ChargeStatementDeliveryStatus" ADD VALUE IF NOT EXISTS 'SENDING';

ALTER TYPE "EmailDeliveryProofStatus" ADD VALUE IF NOT EXISTS 'SENDING';

ALTER TYPE "InvoiceType" ADD VALUE IF NOT EXISTS 'DEPOT_DE_GARANTIE';

ALTER TYPE "LegalForm" ADD VALUE IF NOT EXISTS 'ASSOCIATION';
ALTER TYPE "LegalForm" ADD VALUE IF NOT EXISTS 'FONDATION';
ALTER TYPE "LegalForm" ADD VALUE IF NOT EXISTS 'FONDS_DOTATION';
ALTER TYPE "LegalForm" ADD VALUE IF NOT EXISTS 'MUTUELLE';
ALTER TYPE "LegalForm" ADD VALUE IF NOT EXISTS 'SYNDICAT';
ALTER TYPE "LegalForm" ADD VALUE IF NOT EXISTS 'SCOP';
ALTER TYPE "LegalForm" ADD VALUE IF NOT EXISTS 'SCIC';
ALTER TYPE "LegalForm" ADD VALUE IF NOT EXISTS 'GIP';
ALTER TYPE "LegalForm" ADD VALUE IF NOT EXISTS 'EPIC';
ALTER TYPE "LegalForm" ADD VALUE IF NOT EXISTS 'EPA';
ALTER TYPE "LegalForm" ADD VALUE IF NOT EXISTS 'SEM';
ALTER TYPE "LegalForm" ADD VALUE IF NOT EXISTS 'SPL';
ALTER TYPE "LegalForm" ADD VALUE IF NOT EXISTS 'COLLECTIVITE';
ALTER TYPE "LegalForm" ADD VALUE IF NOT EXISTS 'CHAMBRE_CONSULAIRE';

ALTER TYPE "LotType" ADD VALUE IF NOT EXISTS 'MAISON';
ALTER TYPE "LotType" ADD VALUE IF NOT EXISTS 'STUDIO';

ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'DOCUMENT_RECEIVED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'WEBHOOK_DISABLED';

ALTER TYPE "SignatureStatus" ADD VALUE IF NOT EXISTS 'CREATING';
ALTER TYPE "SignatureStatus" ADD VALUE IF NOT EXISTS 'FAILED';

-- ---------------------------------------------------------------------------
-- Colonnes ajoutées à des tables existantes
-- ---------------------------------------------------------------------------
ALTER TABLE "AccountReview" ADD COLUMN IF NOT EXISTS "reviewedFingerprint" JSONB;

ALTER TABLE "BankAccount" ADD COLUMN IF NOT EXISTS "syncResumeDateFrom" TEXT;
ALTER TABLE "BankAccount" ADD COLUMN IF NOT EXISTS "syncResumeOffset" INTEGER;

ALTER TABLE "Candidate" ADD COLUMN IF NOT EXISTS "convertedAt" TIMESTAMP(3);
ALTER TABLE "Candidate" ADD COLUMN IF NOT EXISTS "convertedTenantId" TEXT;

ALTER TABLE "Document" ADD COLUMN IF NOT EXISTS "aiLastErrorAt" TIMESTAMP(3);
ALTER TABLE "Document" ADD COLUMN IF NOT EXISTS "aiRetryCount" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Document" ADD COLUMN IF NOT EXISTS "fullText" TEXT;
ALTER TABLE "Document" ADD COLUMN IF NOT EXISTS "userTags" TEXT[];
ALTER TABLE "Document" ADD COLUMN IF NOT EXISTS "versionNumber" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "Document" ADD COLUMN IF NOT EXISTS "versionOf" TEXT;

ALTER TABLE "Invoice" ADD COLUMN IF NOT EXISTS "buildingId" TEXT;
ALTER TABLE "Invoice" ADD COLUMN IF NOT EXISTS "einvoicePaymentReportAttempts" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Invoice" ADD COLUMN IF NOT EXISTS "einvoicePaymentReportError" TEXT;
ALTER TABLE "Invoice" ADD COLUMN IF NOT EXISTS "einvoicePaymentReportNextAt" TIMESTAMP(3);
ALTER TABLE "Invoice" ADD COLUMN IF NOT EXISTS "einvoicePaymentReportedAt" TIMESTAMP(3);
ALTER TABLE "Invoice" ADD COLUMN IF NOT EXISTS "note" TEXT;

ALTER TABLE "Lease" ADD COLUMN IF NOT EXISTS "fixedRateMode" "FixedRateMode" NOT NULL DEFAULT 'PAR_REVISION';

ALTER TABLE "SignatureRequest" ADD COLUMN IF NOT EXISTS "sendError" TEXT;
ALTER TABLE "SignatureRequest" ADD COLUMN IF NOT EXISTS "signedDocumentAttempts" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "SignatureRequest" ADD COLUMN IF NOT EXISTS "signedDocumentError" TEXT;
ALTER TABLE "SignatureRequest" ADD COLUMN IF NOT EXISTS "signedDocumentId" TEXT;
ALTER TABLE "SignatureRequest" ADD COLUMN IF NOT EXISTS "statusEventAt" TIMESTAMP(3);
-- Sans effet si la colonne est déjà facultative.
ALTER TABLE "SignatureRequest" ALTER COLUMN "envelopeId" DROP NOT NULL;

ALTER TABLE "Society" ADD COLUMN IF NOT EXISTS "creditNoteNumberYear" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Society" ADD COLUMN IF NOT EXISTS "isDemo" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Society" ADD COLUMN IF NOT EXISTS "nextCreditNoteNumber" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "TenantBalanceAdjustment" ADD COLUMN IF NOT EXISTS "isReconciled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "TenantBalanceAdjustment" ADD COLUMN IF NOT EXISTS "reconciledAt" TIMESTAMP(3);
ALTER TABLE "TenantBalanceAdjustment" ADD COLUMN IF NOT EXISTS "reconciledBankTransactionId" TEXT;

ALTER TABLE "UserSociety" ADD COLUMN IF NOT EXISTS "invitationError" TEXT;
ALTER TABLE "UserSociety" ADD COLUMN IF NOT EXISTS "invitationSentAt" TIMESTAMP(3);

-- JournalEntry.updatedAt : la migration 20261007120000_accounting_integrity_fixes
-- a posé DEFAULT CURRENT_TIMESTAMP ; le schéma le déclare désormais
-- (@default(now()) @updatedAt) au lieu de le retirer. Sans effet si le
-- défaut existe déjà.
ALTER TABLE "JournalEntry" ALTER COLUMN "updatedAt" SET DEFAULT CURRENT_TIMESTAMP;

-- ---------------------------------------------------------------------------
-- Nouvelles tables
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS "InvoiceNumberSequence" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "societyId" TEXT NOT NULL,
    "series" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "lastValue" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "InvoiceNumberSequence_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "RgpdStorageDeletion" (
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

CREATE TABLE IF NOT EXISTS "SupplierInboundAttachment" (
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

CREATE TABLE IF NOT EXISTS "ApiKey" (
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

CREATE TABLE IF NOT EXISTS "Webhook" (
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

CREATE TABLE IF NOT EXISTS "WebhookDelivery" (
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

-- ---------------------------------------------------------------------------
-- Index
-- ---------------------------------------------------------------------------
-- Numéro de bail unique par société (et non plus sur toute la base).
DROP INDEX IF EXISTS "Lease_leaseNumber_key";
CREATE UNIQUE INDEX IF NOT EXISTS "Lease_societyId_leaseNumber_key" ON "Lease"("societyId", "leaseNumber");

CREATE UNIQUE INDEX IF NOT EXISTS "InvoiceNumberSequence_societyId_series_year_key" ON "InvoiceNumberSequence"("societyId", "series", "year");

CREATE UNIQUE INDEX IF NOT EXISTS "RgpdStorageDeletion_storagePath_key" ON "RgpdStorageDeletion"("storagePath");
CREATE INDEX IF NOT EXISTS "RgpdStorageDeletion_gdprRequestId_idx" ON "RgpdStorageDeletion"("gdprRequestId");
CREATE INDEX IF NOT EXISTS "RgpdStorageDeletion_lastAttemptAt_idx" ON "RgpdStorageDeletion"("lastAttemptAt");

CREATE UNIQUE INDEX IF NOT EXISTS "SupplierInboundAttachment_supplierInvoiceId_key" ON "SupplierInboundAttachment"("supplierInvoiceId");
CREATE INDEX IF NOT EXISTS "SupplierInboundAttachment_societyId_status_idx" ON "SupplierInboundAttachment"("societyId", "status");
CREATE INDEX IF NOT EXISTS "SupplierInboundAttachment_status_lastAttemptAt_idx" ON "SupplierInboundAttachment"("status", "lastAttemptAt");
CREATE UNIQUE INDEX IF NOT EXISTS "SupplierInboundAttachment_societyId_provider_emailId_attach_key" ON "SupplierInboundAttachment"("societyId", "provider", "emailId", "attachmentKey");

CREATE UNIQUE INDEX IF NOT EXISTS "ApiKey_prefix_key" ON "ApiKey"("prefix");
CREATE UNIQUE INDEX IF NOT EXISTS "ApiKey_keyHash_key" ON "ApiKey"("keyHash");
CREATE INDEX IF NOT EXISTS "ApiKey_societyId_revokedAt_idx" ON "ApiKey"("societyId", "revokedAt");

CREATE INDEX IF NOT EXISTS "Webhook_societyId_isActive_idx" ON "Webhook"("societyId", "isActive");

CREATE INDEX IF NOT EXISTS "WebhookDelivery_status_nextAttemptAt_idx" ON "WebhookDelivery"("status", "nextAttemptAt");
CREATE INDEX IF NOT EXISTS "WebhookDelivery_webhookId_createdAt_idx" ON "WebhookDelivery"("webhookId", "createdAt");
CREATE INDEX IF NOT EXISTS "WebhookDelivery_societyId_createdAt_idx" ON "WebhookDelivery"("societyId", "createdAt");

CREATE UNIQUE INDEX IF NOT EXISTS "ChargeStatementDeliveryEvent_deliveryId_providerEventId_key" ON "ChargeStatementDeliveryEvent"("deliveryId", "providerEventId");

CREATE INDEX IF NOT EXISTS "Document_versionOf_idx" ON "Document"("versionOf");
CREATE UNIQUE INDEX IF NOT EXISTS "Document_versionOf_versionNumber_key" ON "Document"("versionOf", "versionNumber");

CREATE INDEX IF NOT EXISTS "Invoice_buildingId_idx" ON "Invoice"("buildingId");

CREATE INDEX IF NOT EXISTS "TenantBalanceAdjustment_societyId_isReconciled_idx" ON "TenantBalanceAdjustment"("societyId", "isReconciled");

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
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'InvoiceNumberSequence_societyId_fkey' AND conrelid = '"InvoiceNumberSequence"'::regclass) THEN
    ALTER TABLE "InvoiceNumberSequence" ADD CONSTRAINT "InvoiceNumberSequence_societyId_fkey" FOREIGN KEY ("societyId") REFERENCES "Society"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Invoice_buildingId_fkey' AND conrelid = '"Invoice"'::regclass) THEN
    ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_buildingId_fkey" FOREIGN KEY ("buildingId") REFERENCES "Building"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Document_versionOf_fkey' AND conrelid = '"Document"'::regclass) THEN
    ALTER TABLE "Document" ADD CONSTRAINT "Document_versionOf_fkey" FOREIGN KEY ("versionOf") REFERENCES "Document"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'SupplierInboundAttachment_societyId_fkey' AND conrelid = '"SupplierInboundAttachment"'::regclass) THEN
    ALTER TABLE "SupplierInboundAttachment" ADD CONSTRAINT "SupplierInboundAttachment_societyId_fkey" FOREIGN KEY ("societyId") REFERENCES "Society"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'SupplierInboundAttachment_supplierInvoiceId_fkey' AND conrelid = '"SupplierInboundAttachment"'::regclass) THEN
    ALTER TABLE "SupplierInboundAttachment" ADD CONSTRAINT "SupplierInboundAttachment_supplierInvoiceId_fkey" FOREIGN KEY ("supplierInvoiceId") REFERENCES "SupplierInvoice"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ApiKey_societyId_fkey' AND conrelid = '"ApiKey"'::regclass) THEN
    ALTER TABLE "ApiKey" ADD CONSTRAINT "ApiKey_societyId_fkey" FOREIGN KEY ("societyId") REFERENCES "Society"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ApiKey_createdById_fkey' AND conrelid = '"ApiKey"'::regclass) THEN
    ALTER TABLE "ApiKey" ADD CONSTRAINT "ApiKey_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ApiKey_revokedById_fkey' AND conrelid = '"ApiKey"'::regclass) THEN
    ALTER TABLE "ApiKey" ADD CONSTRAINT "ApiKey_revokedById_fkey" FOREIGN KEY ("revokedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Webhook_societyId_fkey' AND conrelid = '"Webhook"'::regclass) THEN
    ALTER TABLE "Webhook" ADD CONSTRAINT "Webhook_societyId_fkey" FOREIGN KEY ("societyId") REFERENCES "Society"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Webhook_createdById_fkey' AND conrelid = '"Webhook"'::regclass) THEN
    ALTER TABLE "Webhook" ADD CONSTRAINT "Webhook_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Webhook_apiKeyId_fkey' AND conrelid = '"Webhook"'::regclass) THEN
    ALTER TABLE "Webhook" ADD CONSTRAINT "Webhook_apiKeyId_fkey" FOREIGN KEY ("apiKeyId") REFERENCES "ApiKey"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'WebhookDelivery_societyId_fkey' AND conrelid = '"WebhookDelivery"'::regclass) THEN
    ALTER TABLE "WebhookDelivery" ADD CONSTRAINT "WebhookDelivery_societyId_fkey" FOREIGN KEY ("societyId") REFERENCES "Society"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'WebhookDelivery_webhookId_fkey' AND conrelid = '"WebhookDelivery"'::regclass) THEN
    ALTER TABLE "WebhookDelivery" ADD CONSTRAINT "WebhookDelivery_webhookId_fkey" FOREIGN KEY ("webhookId") REFERENCES "Webhook"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
