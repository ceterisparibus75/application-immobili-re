-- Compteur d'essais des lectures IA de documents (décision du 15/12/2026).
--
-- À EXÉCUTER DANS LE SQL EDITOR DE SUPABASE AVANT LE DÉPLOIEMENT du commit
-- « relance automatique des lectures IA plafonnée à 3 essais » : le code lit et
-- écrit ces colonnes (tâche /api/cron/ai-retry, route d'analyse, bouton
-- « Relancer la lecture ») et échouerait sans elles.
--
-- Additif et idempotent (IF NOT EXISTS) : peut être relancé sans effet.
-- Sans CONCURRENTLY : le SQL Editor exécute le script dans une transaction, où
-- CONCURRENTLY est refusé (erreur 25001) ; la table est petite, le verrou de
-- création de l'index dure quelques millisecondes.
--
-- Les documents déjà en erreur partent avec un compteur à 0 : la tâche horaire
-- leur accorde donc encore 3 essais, puis s'arrête.

-- 1. Colonnes
ALTER TABLE "Document" ADD COLUMN IF NOT EXISTS "aiRetryCount" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Document" ADD COLUMN IF NOT EXISTS "aiLastErrorAt" TIMESTAMP(3);

-- 2. Index partiel de la sélection de la tâche horaire (documents en erreur,
--    les moins essayés d'abord). Facultatif : le code fonctionne sans.
CREATE INDEX IF NOT EXISTS "Document_aiStatus_aiRetryCount_error_idx"
  ON "Document" ("aiStatus", "aiRetryCount")
  WHERE "aiStatus" = 'error';

-- 3. Vérification : deux colonnes et l'index attendus, puis la répartition
--    des documents en erreur par nombre d'essais.
SELECT column_name, data_type, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'Document'
  AND column_name IN ('aiRetryCount', 'aiLastErrorAt')
ORDER BY column_name;

SELECT indexname, indexdef
FROM pg_indexes
WHERE schemaname = 'public'
  AND tablename = 'Document'
  AND indexname = 'Document_aiStatus_aiRetryCount_error_idx';

SELECT "aiRetryCount", COUNT(*) AS documents_en_erreur
FROM "Document"
WHERE "aiStatus" = 'error'
GROUP BY "aiRetryCount"
ORDER BY "aiRetryCount";
