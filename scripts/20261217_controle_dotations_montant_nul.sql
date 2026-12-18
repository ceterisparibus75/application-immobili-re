-- Contrôle des dotations d'amortissement de montant nul ou négatif — relecture
-- R15 du 17/12/2026 (décision « Bloquer la clôture ») ; règle des centimes
-- (relecture R17) : montant arrondi au centime nul, soit amount < 0,005 €.
-- LECTURE SEULE : aucune écriture, aucun verrou durable. À exécuter dans
-- Supabase › SQL Editor (production) pour mesurer les données historiques.
-- Ces dotations « à comptabiliser » sont refusées par la génération (écriture
-- vide) : le point bloquant « Dotations de l'exercice passées en écriture » ne
-- les exige pas. Chaque cas se régularise avec l'expert-comptable ; aucune
-- reprise automatique. Statut et exercice du plan affichés pour situer le cas.
SELECT
  a."societyId",
  a."id"                    AS fixed_asset_id,
  a."name"                  AS immobilisation,
  a."status"                AS statut_immobilisation,
  l."id"                    AS depreciation_line_id,
  l."fiscalYear"            AS annee_plan,
  l."periodStart"::date     AS debut_periode,
  l."periodEnd"::date       AS fin_periode,
  l."amount"                AS montant,
  l."status"                AS statut_dotation,
  l."journalEntryId"        AS journal_entry_id
FROM "FixedAssetDepreciationLine" l
JOIN "FixedAsset" a ON a."id" = l."fixedAssetId"
WHERE l."amount" < 0.005
  AND (l."status" = 'PLANNED' OR (l."status" = 'POSTED' AND l."journalEntryId" IS NULL))
ORDER BY a."societyId", a."name", l."fiscalYear";
