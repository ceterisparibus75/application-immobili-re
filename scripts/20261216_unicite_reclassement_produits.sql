-- Unicité de l'écriture de reclassement des produits par nature
-- (audit Codex du 15/12/2026, A140).
--
-- Le code verrouille déjà la société (SELECT … FOR UPDATE) puis contrôle
-- l'existence de la référence sous verrou : deux exécutions simultanées ne
-- créent qu'une écriture. Cet index ajoute une garantie en base : une seule
-- écriture par société et par référence `reclassement-produits:…`.
--
-- Le code ne dépend pas de cet index : il peut être passé avant ou après le
-- déploiement. À exécuter dans Supabase › SQL Editor (production PUIS base
-- de développement). Idempotent (IF NOT EXISTS), sans CONCURRENTLY (la table
-- est petite et l'éditeur SQL exécute dans une transaction).
--
-- ---------------------------------------------------------------------------
-- 0. Contrôle préalable (lecture seule) — doublons existants.
--    Doit renvoyer 0 ligne. Constat en production le 16/12/2026 : 0 écriture
--    de reclassement, donc 0 doublon. Si la requête renvoie des lignes, ne pas
--    aller plus loin : supprimer d'abord le doublon resté en brouillon.
--
-- SELECT "societyId", reference, count(*) AS nb, array_agg(id) AS ids
-- FROM "JournalEntry"
-- WHERE reference LIKE 'reclassement-produits:%'
-- GROUP BY "societyId", reference
-- HAVING count(*) > 1;
-- ---------------------------------------------------------------------------

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "JournalEntry"
    WHERE reference LIKE 'reclassement-produits:%'
    GROUP BY "societyId", reference
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Doublons de reclassement des produits : traiter les doublons avant de créer l''index (requête de contrôle en tête du script)';
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "JournalEntry_reclassement_produits_reference_key"
  ON "JournalEntry" ("societyId", reference)
  WHERE reference LIKE 'reclassement-produits:%';

-- Vérification (doit renvoyer 1 ligne) :
-- SELECT indexname FROM pg_indexes
-- WHERE tablename = 'JournalEntry'
--   AND indexname = 'JournalEntry_reclassement_produits_reference_key';
