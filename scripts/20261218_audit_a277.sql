-- Reprise d'une synchronisation Powens tronquée (audit Codex du 16/12/2026, A284).
--
-- À EXÉCUTER DANS LE SQL EDITOR DE SUPABASE (production ; il n'y a pas de base
-- de développement) AVANT LE DÉPLOIEMENT du commit « Banque : reprise de la
-- synchronisation Powens au dernier décalage (A284) ». Sans les colonnes, toute
-- lecture d'un compte bancaire par Prisma échouerait (Prisma lit toutes les
-- colonnes de "BankAccount").
--
-- Additif et idempotent : colonnes facultatives ajoutées avec IF NOT EXISTS,
-- aucune valeur existante modifiée, aucun index, aucun CONCURRENTLY.
--   "syncResumeOffset"   : décalage Powens atteint par le dernier passage tronqué ;
--   "syncResumeDateFrom" : date de début (AAAA-MM-JJ) de la fenêtre correspondante.
-- Les deux restent nulles tant qu'aucune synchronisation n'atteint le plafond
-- de 1 000 pages de 500 mouvements.

ALTER TABLE "BankAccount" ADD COLUMN IF NOT EXISTS "syncResumeOffset" INTEGER;
ALTER TABLE "BankAccount" ADD COLUMN IF NOT EXISTS "syncResumeDateFrom" TEXT;

-- Vérification : deux lignes attendues.
SELECT column_name, data_type, is_nullable
FROM information_schema.columns
WHERE table_name = 'BankAccount'
  AND column_name IN ('syncResumeOffset', 'syncResumeDateFrom')
ORDER BY column_name;
