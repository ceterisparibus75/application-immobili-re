-- ============================================================================
-- CONTRÔLE EN LECTURE SEULE (aucune écriture) — à exécuter dans Supabase ›
-- SQL Editor (production) AVANT de déployer la migration Prisma
-- prisma/migrations/20261216120000_rattrapage_scripts_sql (audit A293,
-- 16/12/2026) et la correction de 20260511120000_add_amendment_lot_document
-- (audit A292).
--
-- Le build Vercel exécute `prisma migrate deploy` contre la production : la
-- migration de rattrapage n'y doit rien changer. Ce contrôle liste chaque
-- objet qu'elle créerait ou modifierait. Résultat attendu de la requête 2 :
-- AUCUNE LIGNE. Une ligne = un écart à examiner avant le déploiement (la
-- migration le comblerait en production ; pour une clé étrangère ou un index
-- unique absent, des lignes orphelines ou des doublons feraient échouer le
-- build, qui bloquerait alors les déploiements suivants — P3009).
-- ============================================================================

-- 1. Historique des migrations : les 46 migrations du dépôt doivent être
--    appliquées (finished_at renseigné, rolled_back_at vide), dont
--    20260511120000_add_amendment_lot_document. Relevé de production du
--    16/12/2026 : 49 lignes = 46 appliquées + 2 doublons annulés
--    (rolled_back_at renseigné) de 20260502221000_add_fixed_assets et
--    20260625180000_tenant_default_invoice_note + 1 ligne annulée de
--    20261007230000_journal_entry_fiscal_year_not_null, migration absente du
--    dépôt (citée dans FAILED_CANDIDATES de scripts/prisma-migrate-safe.sh).
--    Ces 3 lignes annulées sont sans effet sur `prisma migrate deploy`.
SELECT migration_name,
       finished_at IS NOT NULL AND rolled_back_at IS NULL AS appliquee,
       checksum, finished_at, rolled_back_at, applied_steps_count
FROM "_prisma_migrations"
ORDER BY migration_name, started_at;

-- 2. Écarts entre la production et la migration de rattrapage.
WITH colonnes_attendues(t, c, udt, nullable, defaut) AS (VALUES
  ('AccountReview', 'reviewedFingerprint', 'jsonb', 'YES', ''),
  ('ApiKey', 'createdAt', 'timestamp', 'NO', 'CURRENT_TIMESTAMP'),
  ('ApiKey', 'createdById', 'text', 'YES', ''),
  ('ApiKey', 'id', 'text', 'NO', ''),
  ('ApiKey', 'keyHash', 'text', 'NO', ''),
  ('ApiKey', 'lastUsedAt', 'timestamp', 'YES', ''),
  ('ApiKey', 'name', 'text', 'NO', ''),
  ('ApiKey', 'prefix', 'text', 'NO', ''),
  ('ApiKey', 'readOnly', 'bool', 'NO', 'false'),
  ('ApiKey', 'revokedAt', 'timestamp', 'YES', ''),
  ('ApiKey', 'revokedById', 'text', 'YES', ''),
  ('ApiKey', 'societyId', 'text', 'NO', ''),
  ('BankAccount', 'syncResumeDateFrom', 'text', 'YES', ''),
  ('BankAccount', 'syncResumeOffset', 'int4', 'YES', ''),
  ('Candidate', 'convertedAt', 'timestamp', 'YES', ''),
  ('Candidate', 'convertedTenantId', 'text', 'YES', ''),
  ('Document', 'aiLastErrorAt', 'timestamp', 'YES', ''),
  ('Document', 'aiRetryCount', 'int4', 'NO', '0'),
  ('Document', 'fullText', 'text', 'YES', ''),
  ('Document', 'userTags', '_text', 'YES', ''),
  ('Document', 'versionNumber', 'int4', 'NO', '1'),
  ('Document', 'versionOf', 'text', 'YES', ''),
  ('Invoice', 'buildingId', 'text', 'YES', ''),
  ('Invoice', 'einvoicePaymentReportAttempts', 'int4', 'NO', '0'),
  ('Invoice', 'einvoicePaymentReportError', 'text', 'YES', ''),
  ('Invoice', 'einvoicePaymentReportNextAt', 'timestamp', 'YES', ''),
  ('Invoice', 'einvoicePaymentReportedAt', 'timestamp', 'YES', ''),
  ('Invoice', 'note', 'text', 'YES', ''),
  ('InvoiceNumberSequence', 'createdAt', 'timestamp', 'NO', 'CURRENT_TIMESTAMP'),
  ('InvoiceNumberSequence', 'id', 'text', 'NO', ''),
  ('InvoiceNumberSequence', 'lastValue', 'int4', 'NO', '0'),
  ('InvoiceNumberSequence', 'series', 'text', 'NO', ''),
  ('InvoiceNumberSequence', 'societyId', 'text', 'NO', ''),
  ('InvoiceNumberSequence', 'updatedAt', 'timestamp', 'NO', ''),
  ('InvoiceNumberSequence', 'year', 'int4', 'NO', ''),
  ('Lease', 'fixedRateMode', 'FixedRateMode', 'NO', '''PAR_REVISION''::"FixedRateMode"'),
  ('RgpdStorageDeletion', 'attempts', 'int4', 'NO', '0'),
  ('RgpdStorageDeletion', 'createdAt', 'timestamp', 'NO', 'CURRENT_TIMESTAMP'),
  ('RgpdStorageDeletion', 'gdprRequestId', 'text', 'YES', ''),
  ('RgpdStorageDeletion', 'id', 'text', 'NO', ''),
  ('RgpdStorageDeletion', 'lastAttemptAt', 'timestamp', 'YES', ''),
  ('RgpdStorageDeletion', 'lastError', 'text', 'YES', ''),
  ('RgpdStorageDeletion', 'societyId', 'text', 'YES', ''),
  ('RgpdStorageDeletion', 'storagePath', 'text', 'NO', ''),
  ('RgpdStorageDeletion', 'tenantId', 'text', 'YES', ''),
  ('RgpdStorageDeletion', 'updatedAt', 'timestamp', 'NO', ''),
  ('SignatureRequest', 'sendError', 'text', 'YES', ''),
  ('SignatureRequest', 'signedDocumentAttempts', 'int4', 'NO', '0'),
  ('SignatureRequest', 'signedDocumentError', 'text', 'YES', ''),
  ('SignatureRequest', 'signedDocumentId', 'text', 'YES', ''),
  ('SignatureRequest', 'statusEventAt', 'timestamp', 'YES', ''),
  ('Society', 'creditNoteNumberYear', 'int4', 'NO', '0'),
  ('Society', 'isDemo', 'bool', 'NO', 'false'),
  ('Society', 'nextCreditNoteNumber', 'int4', 'NO', '0'),
  ('SupplierInboundAttachment', 'attachmentKey', 'text', 'NO', ''),
  ('SupplierInboundAttachment', 'attempts', 'int4', 'NO', '0'),
  ('SupplierInboundAttachment', 'contentType', 'text', 'YES', ''),
  ('SupplierInboundAttachment', 'createdAt', 'timestamp', 'NO', 'CURRENT_TIMESTAMP'),
  ('SupplierInboundAttachment', 'emailId', 'text', 'NO', ''),
  ('SupplierInboundAttachment', 'emailReceivedAt', 'timestamp', 'YES', ''),
  ('SupplierInboundAttachment', 'emailSubject', 'text', 'YES', ''),
  ('SupplierInboundAttachment', 'fileName', 'text', 'NO', ''),
  ('SupplierInboundAttachment', 'id', 'text', 'NO', ''),
  ('SupplierInboundAttachment', 'importedAt', 'timestamp', 'YES', ''),
  ('SupplierInboundAttachment', 'inboxEmail', 'text', 'NO', ''),
  ('SupplierInboundAttachment', 'lastAttemptAt', 'timestamp', 'YES', ''),
  ('SupplierInboundAttachment', 'lastError', 'text', 'YES', ''),
  ('SupplierInboundAttachment', 'position', 'int4', 'NO', ''),
  ('SupplierInboundAttachment', 'provider', 'text', 'NO', '''resend''::text'),
  ('SupplierInboundAttachment', 'senderEmail', 'text', 'YES', ''),
  ('SupplierInboundAttachment', 'societyId', 'text', 'NO', ''),
  ('SupplierInboundAttachment', 'status', 'SupplierInboundAttachmentStatus', 'NO', '''RECEIVED''::"SupplierInboundAttachmentStatus"'),
  ('SupplierInboundAttachment', 'storagePath', 'text', 'YES', ''),
  ('SupplierInboundAttachment', 'supplierInvoiceId', 'text', 'YES', ''),
  ('SupplierInboundAttachment', 'updatedAt', 'timestamp', 'NO', ''),
  ('TenantBalanceAdjustment', 'isReconciled', 'bool', 'NO', 'false'),
  ('TenantBalanceAdjustment', 'reconciledAt', 'timestamp', 'YES', ''),
  ('TenantBalanceAdjustment', 'reconciledBankTransactionId', 'text', 'YES', ''),
  ('UserSociety', 'invitationError', 'text', 'YES', ''),
  ('UserSociety', 'invitationSentAt', 'timestamp', 'YES', ''),
  ('Webhook', 'apiKeyId', 'text', 'YES', ''),
  ('Webhook', 'consecutiveFailures', 'int4', 'NO', '0'),
  ('Webhook', 'createdAt', 'timestamp', 'NO', 'CURRENT_TIMESTAMP'),
  ('Webhook', 'createdById', 'text', 'YES', ''),
  ('Webhook', 'disabledAt', 'timestamp', 'YES', ''),
  ('Webhook', 'disabledReason', 'text', 'YES', ''),
  ('Webhook', 'events', '_text', 'YES', ''),
  ('Webhook', 'id', 'text', 'NO', ''),
  ('Webhook', 'isActive', 'bool', 'NO', 'true'),
  ('Webhook', 'secretEncrypted', 'text', 'NO', ''),
  ('Webhook', 'societyId', 'text', 'NO', ''),
  ('Webhook', 'updatedAt', 'timestamp', 'NO', ''),
  ('Webhook', 'url', 'text', 'NO', ''),
  ('WebhookDelivery', 'attempts', 'int4', 'NO', '0'),
  ('WebhookDelivery', 'createdAt', 'timestamp', 'NO', 'CURRENT_TIMESTAMP'),
  ('WebhookDelivery', 'deliveredAt', 'timestamp', 'YES', ''),
  ('WebhookDelivery', 'event', 'text', 'NO', ''),
  ('WebhookDelivery', 'eventId', 'text', 'NO', ''),
  ('WebhookDelivery', 'id', 'text', 'NO', ''),
  ('WebhookDelivery', 'lastAttemptAt', 'timestamp', 'YES', ''),
  ('WebhookDelivery', 'lastError', 'text', 'YES', ''),
  ('WebhookDelivery', 'nextAttemptAt', 'timestamp', 'YES', ''),
  ('WebhookDelivery', 'payload', 'jsonb', 'NO', ''),
  ('WebhookDelivery', 'responseStatus', 'int4', 'YES', ''),
  ('WebhookDelivery', 'societyId', 'text', 'NO', ''),
  ('WebhookDelivery', 'status', 'WebhookDeliveryStatus', 'NO', '''PENDING''::"WebhookDeliveryStatus"'),
  ('WebhookDelivery', 'updatedAt', 'timestamp', 'NO', ''),
  ('WebhookDelivery', 'webhookId', 'text', 'NO', '')
),
ecarts_colonnes AS (
  SELECT 'colonne' AS nature, a.t || '.' || a.c AS objet,
         CASE WHEN c.column_name IS NULL THEN 'absente'
              ELSE 'type ' || c.udt_name || ', nullable ' || c.is_nullable || ', défaut ' || coalesce(c.column_default, '(aucun)')
                   || ' — attendu ' || a.udt || ', ' || a.nullable || ', ' || CASE WHEN a.defaut = '' THEN '(aucun)' ELSE a.defaut END
         END AS detail
  FROM colonnes_attendues a
  LEFT JOIN information_schema.columns c
    ON c.table_schema = 'public' AND c.table_name = a.t AND c.column_name = a.c
  WHERE c.column_name IS NULL
     OR c.udt_name <> a.udt
     OR c.is_nullable <> a.nullable
     OR coalesce(c.column_default, '') <> a.defaut
),
valeurs_attendues(typ, val) AS (VALUES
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
  ('SignatureStatus', 'FAILED'),
  ('FixedRateMode', 'PAR_REVISION'),
  ('FixedRateMode', 'PAR_AN'),
  ('SupplierInboundAttachmentStatus', 'RECEIVED'),
  ('SupplierInboundAttachmentStatus', 'PROCESSING'),
  ('SupplierInboundAttachmentStatus', 'IMPORTED'),
  ('SupplierInboundAttachmentStatus', 'ERROR'),
  ('SupplierInboundAttachmentStatus', 'IGNORED'),
  ('WebhookDeliveryStatus', 'PENDING'),
  ('WebhookDeliveryStatus', 'SUCCEEDED'),
  ('WebhookDeliveryStatus', 'FAILED')
),
ecarts_enums AS (
  SELECT 'valeur d''énumération', v.typ || '.' || v.val, 'absente'
  FROM valeurs_attendues v
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid
    WHERE t.typname = v.typ AND e.enumlabel = v.val)
),
index_attendus(nom) AS (VALUES
  ('ApiKey_keyHash_key'),
  ('ApiKey_prefix_key'),
  ('ApiKey_societyId_revokedAt_idx'),
  ('ChargeStatementDeliveryEvent_deliveryId_providerEventId_key'),
  ('Document_versionOf_idx'),
  ('Document_versionOf_versionNumber_key'),
  ('InvoiceNumberSequence_societyId_series_year_key'),
  ('Invoice_buildingId_idx'),
  ('Lease_societyId_leaseNumber_key'),
  ('RgpdStorageDeletion_gdprRequestId_idx'),
  ('RgpdStorageDeletion_lastAttemptAt_idx'),
  ('RgpdStorageDeletion_storagePath_key'),
  ('SupplierInboundAttachment_societyId_provider_emailId_attach_key'),
  ('SupplierInboundAttachment_societyId_status_idx'),
  ('SupplierInboundAttachment_status_lastAttemptAt_idx'),
  ('SupplierInboundAttachment_supplierInvoiceId_key'),
  ('TenantBalanceAdjustment_societyId_isReconciled_idx'),
  ('WebhookDelivery_societyId_createdAt_idx'),
  ('WebhookDelivery_status_nextAttemptAt_idx'),
  ('WebhookDelivery_webhookId_createdAt_idx'),
  ('Webhook_societyId_isActive_idx')
),
ecarts_index AS (
  SELECT 'index', i.nom, 'absent'
  FROM index_attendus i
  WHERE NOT EXISTS (SELECT 1 FROM pg_indexes x WHERE x.schemaname = 'public' AND x.indexname = i.nom)
),
contraintes_attendues(nom, tab) AS (VALUES
  ('InvoiceNumberSequence_societyId_fkey', 'InvoiceNumberSequence'),
  ('Invoice_buildingId_fkey', 'Invoice'),
  ('Document_versionOf_fkey', 'Document'),
  ('SupplierInboundAttachment_societyId_fkey', 'SupplierInboundAttachment'),
  ('SupplierInboundAttachment_supplierInvoiceId_fkey', 'SupplierInboundAttachment'),
  ('ApiKey_societyId_fkey', 'ApiKey'),
  ('ApiKey_createdById_fkey', 'ApiKey'),
  ('ApiKey_revokedById_fkey', 'ApiKey'),
  ('Webhook_societyId_fkey', 'Webhook'),
  ('Webhook_createdById_fkey', 'Webhook'),
  ('Webhook_apiKeyId_fkey', 'Webhook'),
  ('WebhookDelivery_societyId_fkey', 'WebhookDelivery'),
  ('WebhookDelivery_webhookId_fkey', 'WebhookDelivery')
),
ecarts_contraintes AS (
  SELECT 'clé étrangère', c.tab || '.' || c.nom, 'absente'
  FROM contraintes_attendues c
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_constraint k
    JOIN pg_class r ON r.oid = k.conrelid
    JOIN pg_namespace n ON n.oid = r.relnamespace
    WHERE n.nspname = 'public' AND r.relname = c.tab AND k.conname = c.nom)
),
autres AS (
  SELECT 'index', 'Lease_leaseNumber_key', 'présent : la migration le supprimerait (numéro unique par société)'
  WHERE EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'Lease_leaseNumber_key')
  UNION ALL
  SELECT 'index', 'InvoiceGenerationExclusion_societyId_leaseId_periodStart_period', 'nom tronqué : la migration le renommerait en …_pe_key (sans autre effet)'
  WHERE EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'InvoiceGenerationExclusion_societyId_leaseId_periodStart_period')
  UNION ALL
  SELECT 'colonne', 'SignatureRequest.envelopeId', 'NOT NULL : la migration la rendrait facultative'
  WHERE EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'SignatureRequest' AND column_name = 'envelopeId' AND is_nullable = 'NO')
  UNION ALL
  SELECT 'colonne', 'JournalEntry.updatedAt', 'sans défaut : la migration poserait DEFAULT CURRENT_TIMESTAMP'
  WHERE EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'JournalEntry' AND column_name = 'updatedAt' AND column_default IS NULL)
  UNION ALL
  SELECT 'RLS', c.relname, 'désactivée : la migration l''activerait'
  FROM pg_class c
  WHERE c.relnamespace = 'public'::regnamespace AND NOT c.relrowsecurity
    AND c.relname IN ('InvoiceNumberSequence', 'RgpdStorageDeletion', 'SupplierInboundAttachment', 'ApiKey', 'Webhook', 'WebhookDelivery')
  UNION ALL
  SELECT 'colonne', 'LeaseAmendment.documentId', 'absente (migration 20260511120000)'
  WHERE NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'LeaseAmendment' AND column_name = 'documentId')
)
SELECT * FROM ecarts_colonnes
UNION ALL SELECT * FROM ecarts_enums
UNION ALL SELECT * FROM ecarts_index
UNION ALL SELECT * FROM ecarts_contraintes
UNION ALL SELECT * FROM autres
ORDER BY 1, 2;

-- 3. Propriétaires des tables et types touchés par la migration (un ALTER
--    exige d'en être propriétaire ; rôle de connexion du build : celui de
--    DIRECT_URL). Relevé du 16/12/2026 : tout appartient à `postgres`, rôle de
--    connexion `postgres`. Attendu : une seule valeur de « proprietaire », égale
--    au rôle de connexion (current_user affiché à titre de rappel).
SELECT 'table' AS nature, c.relname AS objet, pg_get_userbyid(c.relowner) AS proprietaire, current_user AS role_courant
FROM pg_class c
WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
  AND c.relname IN ('AccountReview', 'BankAccount', 'Candidate', 'ChargeStatementDeliveryEvent', 'Document', 'Invoice',
                    'InvoiceGenerationExclusion', 'JournalEntry', 'Lease', 'SignatureRequest', 'Society',
                    'TenantBalanceAdjustment', 'UserSociety', 'InvoiceNumberSequence', 'RgpdStorageDeletion',
                    'SupplierInboundAttachment', 'ApiKey', 'Webhook', 'WebhookDelivery')
UNION ALL
SELECT 'type', t.typname, pg_get_userbyid(t.typowner), current_user
FROM pg_type t
WHERE t.typnamespace = 'public'::regnamespace
  AND t.typname IN ('BuildingType', 'ChargeStatementDeliveryStatus', 'EmailDeliveryProofStatus', 'InvoiceType',
                    'LegalForm', 'LotType', 'NotificationType', 'SignatureStatus', 'FixedRateMode',
                    'SupplierInboundAttachmentStatus', 'WebhookDeliveryStatus')
ORDER BY 1, 2;
