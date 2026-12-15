-- Suivi fiable des demandes de signature DocuSign (audit Codex A126 à A129, 16/12/2026).
--
-- À EXÉCUTER DANS LE SQL EDITOR DE SUPABASE AVANT LE DÉPLOIEMENT du commit
-- « Signature électronique : transitions monotones, enregistrement avant envoi,
-- verrou par document, archivage du PDF signé » : le code écrit les nouveaux
-- statuts et colonnes et échouerait sans eux.
--
-- Additif et idempotent : peut être relancé sans effet.
-- ⚠️ Les deux ALTER TYPE … ADD VALUE doivent être exécutés SEULS (une ligne
-- sélectionnée à la fois, hors transaction) : PostgreSQL refuse d'utiliser une
-- valeur d'énumération ajoutée dans la même transaction. Exécuter d'abord la
-- partie 1 ligne par ligne, puis le reste du script d'un seul bloc.

-- 1. Nouveaux statuts (une ligne à la fois)
ALTER TYPE "SignatureStatus" ADD VALUE IF NOT EXISTS 'CREATING';
ALTER TYPE "SignatureStatus" ADD VALUE IF NOT EXISTS 'FAILED';

-- 2. Identifiant d'enveloppe facultatif : la demande est enregistrée AVANT
--    l'envoi (statut CREATING), l'identifiant n'est connu qu'après. L'index
--    unique existant accepte plusieurs valeurs nulles.
ALTER TABLE "SignatureRequest" ALTER COLUMN "envelopeId" DROP NOT NULL;

-- 3. Colonnes de suivi
ALTER TABLE "SignatureRequest" ADD COLUMN IF NOT EXISTS "statusEventAt" TIMESTAMP(3);
ALTER TABLE "SignatureRequest" ADD COLUMN IF NOT EXISTS "sendError" TEXT;
ALTER TABLE "SignatureRequest" ADD COLUMN IF NOT EXISTS "signedDocumentId" TEXT;
ALTER TABLE "SignatureRequest" ADD COLUMN IF NOT EXISTS "signedDocumentError" TEXT;
ALTER TABLE "SignatureRequest" ADD COLUMN IF NOT EXISTS "signedDocumentAttempts" INTEGER NOT NULL DEFAULT 0;

-- 4. Vérification
SELECT unnest(enum_range(NULL::"SignatureStatus")) AS statut;

SELECT column_name, data_type, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'SignatureRequest'
  AND column_name IN ('envelopeId', 'statusEventAt', 'sendError', 'signedDocumentId',
                      'signedDocumentError', 'signedDocumentAttempts')
ORDER BY column_name;

-- Demandes signées sans PDF archivé (reprises par la tâche quotidienne lease-alerts
-- ou le bouton « Récupérer le document signé »)
SELECT COUNT(*) AS signees_sans_pdf
FROM "SignatureRequest"
WHERE status = 'COMPLETED' AND "signedDocumentId" IS NULL;
