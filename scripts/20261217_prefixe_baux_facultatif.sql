-- ============================================================================
-- FACULTATIF — NON EXÉCUTÉ. Renumérotation des baux existants « BAIL-… » avec
-- le préfixe propre de chaque société (17/12/2026).
--
-- À n'exécuter QUE sur décision expresse du propriétaire : les numéros actuels
-- (BAIL-2026-0001 à BAIL-2026-0027…) figurent peut-être déjà sur des documents
-- envoyés (baux signés, avis d'échéance, quittances, courriers, relevés de
-- gestion) ; ces documents ne seront pas modifiés et ne correspondront plus à
-- la fiche du bail.
--
-- Le code ne renumérote JAMAIS automatiquement : sans ce script, les baux
-- existants gardent « BAIL-AAAA-NNNN » et seuls les nouveaux baux prennent le
-- préfixe de la société.
--
-- Fonctionnement :
--   * seules les sociétés dont le préfixe est ENREGISTRÉ ("Society"."leasePrefix",
--     réglé dans « Modifier la société › Numérotation des baux ») sont
--     concernées ; le préfixe proposé à l'écran mais non enregistré n'est pas
--     utilisé. Enregistrer d'abord le préfixe de chaque société visée ;
--   * seul le début « BAIL- » est remplacé : BAIL-2026-0007 → MOI-2026-0007
--     (année et numéro conservés, le compteur n'est pas touché) ;
--   * sauvegarde préalable de chaque numéro modifié dans
--     "_backup_20261217_numeros_baux" (la première valeur sauvegardée est gardée) ;
--   * idempotent : un bail déjà renuméroté ne commence plus par « BAIL- » ;
--   * arrêt sans rien modifier si un nouveau numéro existe déjà dans la société
--     (index unique "Lease_societyId_leaseNumber_key").
--
-- Retour arrière (si besoin) :
--   UPDATE "Lease" l SET "leaseNumber" = b."leaseNumber"
--   FROM "_backup_20261217_numeros_baux" b WHERE b.id = l.id;
-- ============================================================================

BEGIN;

-- 0. Aperçu (lecture seule) : numéros qui seraient modifiés.
SELECT s.name, l."leaseNumber" AS ancien, s."leasePrefix" || substr(l."leaseNumber", 5) AS nouveau
FROM "Lease" l
JOIN "Society" s ON s.id = l."societyId"
WHERE left(l."leaseNumber", 5) = 'BAIL-'
  AND s."leasePrefix" ~ '^[A-Z0-9]{2,10}$'
  AND s."leasePrefix" <> 'BAIL'
ORDER BY s.name, l."leaseNumber";

-- 1. Collision avec un numéro existant : arrêt.
DO $$
DECLARE
  collisions integer;
BEGIN
  SELECT count(*) INTO collisions
  FROM "Lease" l
  JOIN "Society" s ON s.id = l."societyId"
  JOIN "Lease" autre
    ON autre."societyId" = l."societyId"
   AND autre."leaseNumber" = s."leasePrefix" || substr(l."leaseNumber", 5)
  WHERE left(l."leaseNumber", 5) = 'BAIL-'
    AND s."leasePrefix" ~ '^[A-Z0-9]{2,10}$'
    AND s."leasePrefix" <> 'BAIL';
  IF collisions > 0 THEN
    RAISE EXCEPTION 'Renumérotation interrompue : % nouveau(x) numéro(s) déjà pris dans la société', collisions;
  END IF;
END $$;

-- 2. Sauvegarde.
CREATE TABLE IF NOT EXISTS "_backup_20261217_numeros_baux" (
  id            text PRIMARY KEY,
  "societyId"   text NOT NULL,
  "leaseNumber" text NOT NULL,
  "savedAt"     timestamptz NOT NULL DEFAULT now()
);

INSERT INTO "_backup_20261217_numeros_baux" (id, "societyId", "leaseNumber")
SELECT l.id, l."societyId", l."leaseNumber"
FROM "Lease" l
JOIN "Society" s ON s.id = l."societyId"
WHERE left(l."leaseNumber", 5) = 'BAIL-'
  AND s."leasePrefix" ~ '^[A-Z0-9]{2,10}$'
  AND s."leasePrefix" <> 'BAIL'
ON CONFLICT (id) DO NOTHING;

-- 3. Renumérotation : « BAIL- » remplacé par le préfixe de la société.
UPDATE "Lease" l
SET "leaseNumber" = s."leasePrefix" || substr(l."leaseNumber", 5),
    "updatedAt" = now()
FROM "Society" s
WHERE s.id = l."societyId"
  AND left(l."leaseNumber", 5) = 'BAIL-'
  AND s."leasePrefix" ~ '^[A-Z0-9]{2,10}$'
  AND s."leasePrefix" <> 'BAIL';

-- 4. Contrôle : baux encore en « BAIL- » par société (attendu : 0 pour les sociétés à préfixe enregistré).
SELECT s.name, s."leasePrefix", count(*) FILTER (WHERE left(l."leaseNumber", 5) = 'BAIL-') AS restant_bail
FROM "Society" s
LEFT JOIN "Lease" l ON l."societyId" = s.id
GROUP BY s.name, s."leasePrefix"
ORDER BY s.name;

COMMIT;
