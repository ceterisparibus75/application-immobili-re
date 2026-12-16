-- Réception des factures fournisseurs et preuves d'envoi (audit Codex du
-- 16/12/2026, A225, A228 et A230).
--
-- 1. A225 — Registre des pièces jointes reçues par courriel
--    ("SupplierInboundAttachment") : chaque pièce d'un courriel reçu à une
--    boîte de réception de factures est enregistrée avec un statut (reçue, en
--    cours, importée, en erreur avec le motif, écartée), le nombre d'essais et
--    la facture créée. Unicité (société, fournisseur, courriel, pièce) : une
--    même pièce n'est jamais importée deux fois, même si le webhook est rejoué.
-- 2. A230 — Statut « en cours d'envoi » (SENDING) des preuves d'envoi : la
--    preuve est créée AVANT l'appel à Resend, puis l'identifiant Resend lui est
--    rattaché ; un événement immédiat n'est plus perdu.
-- 3. A228 — Unicité de l'historique des décomptes de charges
--    ("ChargeStatementDeliveryEvent") par (décompte, identifiant d'événement).
--    Contrôle préalable : le script s'ARRÊTE, sans rien créer, s'il existe des
--    doublons. Production au 16/12/2026 (lecture seule) : 0 ligne, 0 doublon.
--
-- CODE QUI EN DÉPEND (ne pas déployer avant d'avoir exécuté ce script) :
--   - src/lib/supplier-inbound-import.ts, src/app/api/webhooks/email-inbound/route.ts,
--     src/app/api/cron/supplier-inbound-retry/route.ts et la reprise manuelle de
--     l'écran Factures fournisseurs (table SupplierInboundAttachment) ;
--   - src/lib/email.ts (sendMail) et src/actions/charge-statement.ts
--     (statut SENDING).
--
-- À exécuter dans Supabase › SQL Editor AVANT de déployer ce code, en
-- production (il n'y a pas de base de développement). Additif et idempotent.
-- Sans CONCURRENTLY (le SQL Editor exécute dans une transaction ; les tables
-- concernées sont vides ou petites).

-- ─── 1. Registre des pièces jointes reçues ───────────────────────────────────

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'SupplierInboundAttachmentStatus') THEN
    CREATE TYPE "SupplierInboundAttachmentStatus" AS ENUM ('RECEIVED', 'PROCESSING', 'IMPORTED', 'ERROR', 'IGNORED');
  END IF;
END $$;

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

CREATE UNIQUE INDEX IF NOT EXISTS "SupplierInboundAttachment_supplierInvoiceId_key"
  ON "SupplierInboundAttachment"("supplierInvoiceId");
CREATE UNIQUE INDEX IF NOT EXISTS "SupplierInboundAttachment_societyId_provider_emailId_attach_key"
  ON "SupplierInboundAttachment"("societyId", "provider", "emailId", "attachmentKey");
CREATE INDEX IF NOT EXISTS "SupplierInboundAttachment_societyId_status_idx"
  ON "SupplierInboundAttachment"("societyId", "status");
CREATE INDEX IF NOT EXISTS "SupplierInboundAttachment_status_lastAttemptAt_idx"
  ON "SupplierInboundAttachment"("status", "lastAttemptAt");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'SupplierInboundAttachment_societyId_fkey') THEN
    ALTER TABLE "SupplierInboundAttachment"
      ADD CONSTRAINT "SupplierInboundAttachment_societyId_fkey"
      FOREIGN KEY ("societyId") REFERENCES "Society"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'SupplierInboundAttachment_supplierInvoiceId_fkey') THEN
    ALTER TABLE "SupplierInboundAttachment"
      ADD CONSTRAINT "SupplierInboundAttachment_supplierInvoiceId_fkey"
      FOREIGN KEY ("supplierInvoiceId") REFERENCES "SupplierInvoice"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- Accès direct par l'API Supabase fermé, comme les autres tables (l'application
-- passe par Prisma avec le rôle propriétaire).
ALTER TABLE "SupplierInboundAttachment" ENABLE ROW LEVEL SECURITY;

-- ─── 2. Statut « en cours d'envoi » des preuves ──────────────────────────────

ALTER TYPE "EmailDeliveryProofStatus" ADD VALUE IF NOT EXISTS 'SENDING' BEFORE 'SENT';
ALTER TYPE "ChargeStatementDeliveryStatus" ADD VALUE IF NOT EXISTS 'SENDING' BEFORE 'SENT';

-- ─── 3. Unicité de l'historique des décomptes ────────────────────────────────

DO $$
DECLARE
  nb_doublons integer;
BEGIN
  SELECT count(*) INTO nb_doublons
  FROM (
    SELECT "deliveryId", "providerEventId"
    FROM "ChargeStatementDeliveryEvent"
    WHERE "providerEventId" IS NOT NULL
    GROUP BY 1, 2
    HAVING count(*) > 1
  ) d;
  IF nb_doublons > 0 THEN
    RAISE EXCEPTION 'Historique des décomptes : % couple(s) (décompte, événement) en double, à dédoublonner avant de créer la contrainte', nb_doublons;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "ChargeStatementDeliveryEvent_deliveryId_providerEventId_key"
  ON "ChargeStatementDeliveryEvent"("deliveryId", "providerEventId");

-- ─── Contrôles ───────────────────────────────────────────────────────────────

SELECT 'table' AS objet, count(*)::text AS valeur
FROM information_schema.tables WHERE table_name = 'SupplierInboundAttachment'
UNION ALL
SELECT 'SENDING preuves', count(*)::text FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
WHERE t.typname = 'EmailDeliveryProofStatus' AND e.enumlabel = 'SENDING'
UNION ALL
SELECT 'SENDING décomptes', count(*)::text FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
WHERE t.typname = 'ChargeStatementDeliveryStatus' AND e.enumlabel = 'SENDING'
UNION ALL
SELECT 'index unique historique', count(*)::text FROM pg_indexes
WHERE indexname = 'ChargeStatementDeliveryEvent_deliveryId_providerEventId_key';
