-- Conversion unique d'une candidature en locataire (audit Codex A130, 16/12/2026).
--
-- À EXÉCUTER DANS LE SQL EDITOR DE SUPABASE AVANT LE DÉPLOIEMENT du commit
-- « Candidatures : conversion unique, création et historique dans une même
-- transaction, coordonnées modifiables » : la conversion pose « convertedAt »
-- par une mise à jour conditionnelle et échouerait sans ces colonnes.
--
-- Additif et idempotent (IF NOT EXISTS) : peut être relancé sans effet.
--
-- Aucune contrainte d'unicité société + courriel n'est posée sur "Tenant" :
-- le 16/12/2026, la production compte un groupe de 7 locataires actifs d'une
-- même société partageant le même courriel (doublons légitimes possibles).

ALTER TABLE "Candidate" ADD COLUMN IF NOT EXISTS "convertedAt" TIMESTAMP(3);
ALTER TABLE "Candidate" ADD COLUMN IF NOT EXISTS "convertedTenantId" TEXT;

-- Reprise : une candidature déjà convertie avant ce script (activité
-- « Candidature convertie en locataire ») est marquée convertie, pour qu'une
-- nouvelle conversion ne crée pas un second locataire. Le locataire n'étant pas
-- tracé, "convertedTenantId" est retrouvé par le courriel dans la société.
UPDATE "Candidate" c
SET "convertedAt" = a."createdAt",
    "convertedTenantId" = (
      SELECT t.id FROM "Tenant" t
      WHERE t."societyId" = c."societyId"
        AND c.email IS NOT NULL
        AND lower(trim(t.email)) = lower(trim(c.email))
      ORDER BY t."createdAt" ASC
      LIMIT 1
    )
FROM (
  SELECT "candidateId", MIN("createdAt") AS "createdAt"
  FROM "CandidateActivity"
  WHERE content LIKE 'Candidature convertie en locataire%'
  GROUP BY "candidateId"
) a
WHERE a."candidateId" = c.id
  AND c."convertedAt" IS NULL;

-- Vérification
SELECT column_name, data_type, is_nullable
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'Candidate'
  AND column_name IN ('convertedAt', 'convertedTenantId')
ORDER BY column_name;

SELECT COUNT(*) FILTER (WHERE "convertedAt" IS NOT NULL) AS converties,
       COUNT(*) AS candidatures
FROM "Candidate";
