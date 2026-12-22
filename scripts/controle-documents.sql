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
