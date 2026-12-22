-- Revue manuelle interne. Aucun nom de pièce, chemin signé ou contenu.
SELECT key, CASE WHEN key='document-monitor:v1:first' THEN to_jsonb(value) ELSE value::jsonb - 'ids' END AS bilan
FROM "AppSetting" WHERE key LIKE 'document-monitor:v1:%' ORDER BY key;

WITH revue AS (
  SELECT jsonb_array_elements_text(value::jsonb->'ids')::uuid AS id
  FROM "AppSetting" WHERE key='document-monitor:v1:inventory'
)
SELECT r.id, o.id IS NOT NULL AS encore_present,
       CASE WHEN split_part(o.name,'/',1) IN ('temp','insurance','documents','logos','invoices','quittances')
            THEN split_part(o.name,'/',1) ELSE 'autre' END AS categorie,
       o.metadata->>'size' AS octets, o.updated_at
FROM revue r LEFT JOIN storage.objects o ON o.id=r.id
ORDER BY o.updated_at;

-- Dossiers à vérifier indépendamment des objets non référencés.
-- Bucket de production. Adapter "documents" pour une autre installation.
WITH permanent AS (
  SELECT name FROM storage.objects WHERE bucket_id='documents' AND name NOT LIKE 'temp/%'
)
SELECT 'bail' AS type, l."societyId", l.id FROM "Lease" l
WHERE l."deletedAt" IS NULL AND l.status='EN_COURS'
  AND NOT EXISTS (SELECT 1 FROM permanent WHERE name=l."leaseFileStoragePath")
  AND NOT EXISTS (SELECT 1 FROM "Document" d JOIN permanent p ON p.name=d."storagePath"
    WHERE d."societyId"=l."societyId" AND d."leaseId"=l.id AND d.category='bail' AND d."deletedAt" IS NULL)
UNION ALL SELECT 'quittance',i."societyId",i.id FROM "Invoice" i
WHERE i."invoiceType"='QUITTANCE' AND i.status='PAYE'
  AND NOT EXISTS (SELECT 1 FROM permanent WHERE name=i."fileUrl")
  AND i."createdAt" < now() - interval '1 hour' ORDER BY 1,2,3;
