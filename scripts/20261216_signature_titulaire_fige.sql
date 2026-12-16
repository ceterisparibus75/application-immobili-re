-- Signature électronique : titulaire du bail figé dans la demande (audit A434).
-- À exécuter dans Supabase › SQL Editor AVANT le déploiement du code
-- (équivalent de prisma/migrations/20261216240000_signature_titulaire_fige).
-- Idempotent : peut être rejoué sans effet. Aucune donnée modifiée.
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

RESET lock_timeout;

-- Contrôle (lecture seule) : la colonne existe.
-- SELECT column_name, data_type, is_nullable
-- FROM information_schema.columns
-- WHERE table_schema = current_schema() AND table_name = 'SignatureRequest' AND column_name = 'tenantId';

-- Contrôle (lecture seule) : demandes de bail terminées non archivées dont le
-- titulaire a vraiment changé après l'envoi (elles seront archivées sans
-- rattachement nominatif, description « locataire à rattacher »). Même règle
-- que hasTenantChangeSince (src/lib/signature-archive.ts) : seule compte une
-- ligne de transfert (transferType renseigné) ou un titulaire différent du
-- titulaire d'origine (première ligne par date de début), enregistrée ou
-- prenant effet après l'envoi. La ligne initiale écrite à la création du bail
-- (startDate = début du bail, parfois postérieur à l'envoi) ne compte jamais.
-- SELECT sr.id, sr."leaseId", sr."createdAt"
-- FROM "SignatureRequest" sr
-- WHERE sr.status = 'COMPLETED' AND sr."signedDocumentId" IS NULL AND sr."leaseId" IS NOT NULL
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
