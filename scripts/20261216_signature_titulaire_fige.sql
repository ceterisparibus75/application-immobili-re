-- Signature électronique : titulaire du bail figé dans la demande (audit A434).
-- À exécuter dans Supabase › SQL Editor AVANT le déploiement du code
-- (équivalent de prisma/migrations/20261216240000_signature_titulaire_fige).
-- Idempotent : peut être rejoué sans effet. Aucune donnée modifiée.
-- Colonnes : "tenantId" (A434), "statusCheckFailures" et "statusCheckNextAt"
-- (A558, suivi des relectures DocuSign : recul exponentiel et abandon signalé),
-- "statusUnavailableSince" (décision du 17/12/2026 : début d'une panne générale
-- de DocuSign pour la demande ; avis après 3 jours d'envoi incertain bloqué),
-- "blockedNoticeSentAt" (relecture R15 : dernier avis émis, une fois par panne).
SET lock_timeout = '5s';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'SignatureRequest'
      AND column_name = 'tenantId'
  ) THEN
    ALTER TABLE "SignatureRequest" ADD COLUMN "tenantId" TEXT;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'SignatureRequest'
      AND column_name = 'statusCheckFailures'
  ) THEN
    ALTER TABLE "SignatureRequest" ADD COLUMN "statusCheckFailures" INTEGER NOT NULL DEFAULT 0;
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'SignatureRequest'
      AND column_name = 'statusCheckNextAt'
  ) THEN
    ALTER TABLE "SignatureRequest" ADD COLUMN "statusCheckNextAt" TIMESTAMP(3);
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'SignatureRequest'
      AND column_name = 'statusUnavailableSince'
  ) THEN
    ALTER TABLE "SignatureRequest" ADD COLUMN "statusUnavailableSince" TIMESTAMP(3);
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'SignatureRequest'
      AND column_name = 'blockedNoticeSentAt'
  ) THEN
    ALTER TABLE "SignatureRequest" ADD COLUMN "blockedNoticeSentAt" TIMESTAMP(3);
  END IF;
END $$;

RESET lock_timeout;

-- Contrôle (lecture seule) : les cinq colonnes existent.
-- SELECT column_name, data_type, is_nullable, column_default
-- FROM information_schema.columns
-- WHERE table_schema = current_schema() AND table_name = 'SignatureRequest'
--   AND column_name IN ('tenantId', 'statusCheckFailures', 'statusCheckNextAt', 'statusUnavailableSince',
--     'blockedNoticeSentAt');

-- Contrôle (lecture seule, A557) — À LANCER AVANT LE DÉPLOIEMENT : demandes
-- restées « envoi en cours » ou « échec » alors qu'une enveloppe leur est
-- rattachée (rattachement interrompu de l'ancien code). Décision du 16/12/2026 :
-- le code ne les remet plus « envoyées » à l'aveugle ; il lit chaque enveloppe
-- chez DocuSign (reprise quotidienne, bouton « Vérifier auprès de DocuSign »,
-- nouvel envoi du même bail) et applique son vrai statut. Dès le déploiement,
-- chacune BLOQUE le renvoi de son bail ou document tant que DocuSign n'a pas
-- répondu ; une enveloppe confirmée introuvable (deux lectures) débloque la
-- demande (échec, notification). Une enveloppe illisible pour une autre raison
-- garde le bail bloqué : relever ces lignes avant le déploiement pour les
-- suivre (bouton du bail, notifications « Vérification DocuSign interrompue »).
-- SELECT id, "societyId", "leaseId", "documentId", status, "envelopeId", "createdAt"
-- FROM "SignatureRequest"
-- WHERE status IN ('CREATING', 'FAILED') AND "envelopeId" IS NOT NULL;

-- Contrôle (lecture seule) : demandes de bail terminées non archivées envoyées
-- AVANT le figement du titulaire ("tenantId" nul). Décision du 16/12/2026 : leur
-- PDF signé sera TOUJOURS archivé sans locataire, « à classer » (motif « envoyé
-- avant le figement du titulaire, à rattacher manuellement »), et signalé aux
-- gestionnaires.
-- SELECT sr.id, sr."leaseId", sr."createdAt"
-- FROM "SignatureRequest" sr
-- WHERE sr.status IN ('SENT', 'DELIVERED', 'COMPLETED') AND sr."signedDocumentId" IS NULL
--   AND sr."leaseId" IS NOT NULL AND sr."tenantId" IS NULL;

-- Contrôle (lecture seule) : demandes au titulaire figé dont le bail a été
-- vraiment transféré après l'envoi (seul cas de non-rattachement, « à classer »).
-- Même règle que hasTenantChangeSince (src/lib/signature-archive.ts) : ligne de
-- transfert (transferType renseigné) ou titulaire différent du titulaire
-- d'origine (première ligne par date de début), enregistrée ou prenant effet
-- après l'envoi ; la ligne initiale écrite à la création du bail ne compte jamais.
-- SELECT sr.id, sr."leaseId", sr."createdAt"
-- FROM "SignatureRequest" sr
-- WHERE sr.status IN ('SENT', 'DELIVERED', 'COMPLETED') AND sr."signedDocumentId" IS NULL
--   AND sr."leaseId" IS NOT NULL AND sr."tenantId" IS NOT NULL
--   AND EXISTS (
--     SELECT 1 FROM "LeaseTenantHistory" h
--     WHERE h."leaseId" = sr."leaseId"
--       AND (h."createdAt" >= sr."createdAt" OR h."startDate" >= sr."createdAt")
--       AND (
--         h."transferType" IS NOT NULL
--         OR h."tenantId" IS DISTINCT FROM (
--           SELECT o."tenantId" FROM "LeaseTenantHistory" o
--           WHERE o."leaseId" = sr."leaseId"
--           ORDER BY o."startDate" ASC, o."createdAt" ASC
--           LIMIT 1
--         )
--       )
--   );
