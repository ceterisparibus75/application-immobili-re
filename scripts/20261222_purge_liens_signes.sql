-- Après déploiement des écritures sans jeton. Rejouable, sans afficher les liens.
-- Les fichiers sans chemin stable restent à rapprocher avant toute modification.
BEGIN;
SET LOCAL lock_timeout = '5s';

UPDATE "Document" SET "fileUrl" = "storagePath"
WHERE "fileUrl" LIKE '%/storage/v1/object/sign/%?token=%'
  AND split_part("storagePath", '/', 2) = "societyId"
  AND split_part("storagePath", '/', 3) <> '';

UPDATE "Lease" SET "leaseFileUrl" = "leaseFileStoragePath"
WHERE "leaseFileUrl" LIKE '%/storage/v1/object/sign/%?token=%'
  AND split_part("leaseFileStoragePath", '/', 2) = "societyId"
  AND split_part("leaseFileStoragePath", '/', 3) <> '';

UPDATE "Diagnostic" d SET "fileUrl" = d."fileStoragePath"
FROM "Building" b
WHERE d."buildingId" = b.id AND d."fileUrl" LIKE '%/storage/v1/object/sign/%?token=%'
  AND split_part(d."fileStoragePath", '/', 2) = b."societyId"
  AND split_part("fileStoragePath", '/', 3) <> '';

SELECT 'Document' AS source, count(*) AS restants FROM "Document" WHERE "fileUrl" LIKE '%/storage/v1/object/sign/%?token=%'
UNION ALL SELECT 'Lease', count(*) FROM "Lease" WHERE "leaseFileUrl" LIKE '%/storage/v1/object/sign/%?token=%'
UNION ALL SELECT 'Diagnostic', count(*) FROM "Diagnostic" WHERE "fileUrl" LIKE '%/storage/v1/object/sign/%?token=%';
COMMIT;
