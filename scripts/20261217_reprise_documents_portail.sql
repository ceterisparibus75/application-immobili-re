-- Reprise des documents déposés depuis le portail locataire sans fiche GED
-- (audit A217, 17/12/2026).
--
-- Avant le correctif, `POST /api/portal/upload-document` déposait le fichier sous
-- `portal/<societyId>/<tenantId>/<horodatage ms>-<nom nettoyé>` sans créer de
-- fiche `Document` : le gestionnaire ne le voyait nulle part.
--
-- Constat en production (lecture seule, 17/12/2026) : 4 fichiers, 3 locataires,
-- 2 sociétés, tous PDF, déposés entre le 12/05/2026 et le 19/06/2026, aucun avec
-- fiche ; chaque locataire existe, est actif et a un seul bail en cours.
--
-- Ce script crée la fiche manquante de chaque fichier `portal/…` du bucket
-- `documents` dont les métadonnées le permettent :
--   - chemin conforme (4 segments) ;
--   - société et locataire existants, locataire de cette société et non supprimé ;
--   - aucune fiche existante pour ce chemin (storagePath ou fileUrl).
-- Fiche créée : catégorie `transmis_locataire`, rattachée au locataire, au bail
-- (et au lot) si le locataire a UN seul bail en cours, date de création = date du
-- dépôt dans le stockage, nom = nom nettoyé (le nom d'origine n'a pas été
-- conservé), lecture IA « pending » pour les PDF/images (relance horaire ai-retry).
-- Aucune notification n'est créée pour ces dépôts anciens.
--
-- Idempotent : identifiant déterministe (md5 du chemin) + NOT EXISTS + ON CONFLICT.
-- Additif : n'écrit que dans "Document". Production seulement (pas de base de dev).
-- Indépendant du déploiement : peut être exécuté avant ou après.

-- 1. Aperçu (lecture seule) : fichiers concernés et rattachement prévu.
SELECT o.name AS chemin, o.created_at AS depose_le,
       split_part(o.name, '/', 2) AS societe, split_part(o.name, '/', 3) AS locataire,
       (SELECT count(*) FROM "Lease" l
         WHERE l."tenantId" = t.id AND l."societyId" = t."societyId"
           AND l."deletedAt" IS NULL AND l.status = 'EN_COURS') AS baux_en_cours
FROM storage.objects o
JOIN "Tenant" t ON t.id = split_part(o.name, '/', 3)
               AND t."societyId" = split_part(o.name, '/', 2)
               AND t."deletedAt" IS NULL
WHERE o.bucket_id = 'documents'
  AND o.name LIKE 'portal/%/%/%'
  AND array_length(string_to_array(o.name, '/'), 1) = 4
  AND NOT EXISTS (SELECT 1 FROM "Document" d WHERE d."storagePath" = o.name OR d."fileUrl" = o.name)
ORDER BY o.created_at;

-- 2. Création des fiches manquantes.
INSERT INTO "Document" (
  "id", "createdAt", "societyId", "tenantId", "leaseId", "lotId",
  "fileName", "fileUrl", "storagePath", "fileSize", "mimeType",
  "category", "description", "aiStatus", "userTags", "aiTags"
)
SELECT
  'reprise_portail_' || substr(md5(o.name), 1, 20),
  o.created_at AT TIME ZONE 'UTC',
  t."societyId",
  t.id,
  bail.id,
  bail."lotId",
  regexp_replace(split_part(o.name, '/', 4), '^[0-9]+-', ''),
  o.name,
  o.name,
  NULLIF(o.metadata->>'size', '')::int,
  o.metadata->>'mimetype',
  'transmis_locataire',
  'Transmis par le locataire depuis son espace (repris le 17/12/2026)',
  CASE WHEN o.metadata->>'mimetype' IN ('application/pdf', 'image/jpeg', 'image/png') THEN 'pending' END,
  ARRAY[]::text[],
  ARRAY[]::text[]
FROM storage.objects o
JOIN "Tenant" t ON t.id = split_part(o.name, '/', 3)
               AND t."societyId" = split_part(o.name, '/', 2)
               AND t."deletedAt" IS NULL
LEFT JOIN LATERAL (
  SELECT l.id, l."lotId"
  FROM "Lease" l
  WHERE l."tenantId" = t.id AND l."societyId" = t."societyId"
    AND l."deletedAt" IS NULL AND l.status = 'EN_COURS'
    AND (SELECT count(*) FROM "Lease" l2
          WHERE l2."tenantId" = t.id AND l2."societyId" = t."societyId"
            AND l2."deletedAt" IS NULL AND l2.status = 'EN_COURS') = 1
) bail ON TRUE
WHERE o.bucket_id = 'documents'
  AND o.name LIKE 'portal/%/%/%'
  AND array_length(string_to_array(o.name, '/'), 1) = 4
  AND NOT EXISTS (SELECT 1 FROM "Document" d WHERE d."storagePath" = o.name OR d."fileUrl" = o.name)
ON CONFLICT ("id") DO NOTHING;

-- 3. Contrôle : doit renvoyer 0.
SELECT count(*) AS fichiers_portail_sans_fiche
FROM storage.objects o
WHERE o.bucket_id = 'documents'
  AND o.name LIKE 'portal/%'
  AND NOT EXISTS (SELECT 1 FROM "Document" d WHERE d."storagePath" = o.name OR d."fileUrl" = o.name);
