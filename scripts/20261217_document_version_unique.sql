-- Unicité du numéro de version d'un document (audit A67, 15/12/2026).
--
-- À EXÉCUTER DANS LE SQL EDITOR DE SUPABASE AVANT LE DÉPLOIEMENT du commit
-- « contrainte d'unicité (parent, numéro de version) » (prisma/schema.prisma :
-- @@unique([versionOf, versionNumber])). La route de dépôt d'une version
-- (POST /api/documents/upload-version) sérialise déjà les dépôts par un verrou
-- de ligne sur le document parent ; cet index est le filet de sécurité en base :
-- deux lignes ne peuvent plus porter le même numéro pour le même parent.
--
-- Idempotent (IF NOT EXISTS) : peut être relancé sans effet.
-- Sans CONCURRENTLY : le SQL Editor exécute le script dans une transaction, où
-- CONCURRENTLY est refusé (erreur 25001) ; la table est petite, le verrou de
-- création de l'index dure quelques millisecondes.
-- Les documents originaux ("versionOf" NULL) ne sont pas concernés : PostgreSQL
-- tient les NULL pour distincts dans un index unique.
--
-- Contrôle en production (lecture seule, 16/12/2026) : 383 documents, aucune
-- version (versionOf renseigné), donc aucun doublon.

-- 1. Doublons existants (parent, numéro de version) : la liste doit être vide.
--    S'il en existe, l'index n'est PAS créé (étape 2) : renuméroter d'abord les
--    versions en double (la plus récente prend le numéro libre suivant), puis
--    relancer le script.
SELECT "versionOf"      AS document_parent,
       "versionNumber"  AS numero_version,
       COUNT(*)         AS lignes,
       ARRAY_AGG("id" ORDER BY "createdAt") AS documents
FROM "Document"
WHERE "versionOf" IS NOT NULL
GROUP BY "versionOf", "versionNumber"
HAVING COUNT(*) > 1
ORDER BY "versionOf", "versionNumber";

-- 2. Création de l'index unique, seulement en l'absence de doublon.
DO $$
DECLARE
  doublons INTEGER;
BEGIN
  SELECT COUNT(*) INTO doublons
  FROM (
    SELECT 1
    FROM "Document"
    WHERE "versionOf" IS NOT NULL
    GROUP BY "versionOf", "versionNumber"
    HAVING COUNT(*) > 1
  ) d;

  IF doublons > 0 THEN
    RAISE WARNING 'Index unique NON créé : % numéro(s) de version en double (voir la requête 1).', doublons;
  ELSE
    CREATE UNIQUE INDEX IF NOT EXISTS "Document_versionOf_versionNumber_key"
      ON "Document" ("versionOf", "versionNumber");
    RAISE NOTICE 'Index unique "Document_versionOf_versionNumber_key" présent.';
  END IF;
END $$;

-- 3. Vérification : l'index doit apparaître (une ligne).
SELECT indexname, indexdef
FROM pg_indexes
WHERE schemaname = 'public'
  AND tablename = 'Document'
  AND indexname = 'Document_versionOf_versionNumber_key';
