-- Contrôle des immobilisations — audit externe du 16/12/2026, constats A363 à A366.
-- LECTURE SEULE : aucune écriture, aucun verrou durable. À exécuter dans
-- Supabase › SQL Editor (production) pour mesurer les données historiques.
-- Aucune reprise automatique : chaque cas se régularise avec l'expert-comptable.
-- Centimes calculés comme Math.round : floor(x * 100 + 0.5) en double précision.

-- 1) A363 — Dotations comptabilisées dont l'écriture ne correspond plus au plan
--    (montant ou comptes modifiés au journal avant le correctif). Le registre
--    compte « montant_plan » ; la comptabilité, « debit_dotation ».
SELECT
  a."societyId",
  a."id"            AS fixed_asset_id,
  a."name"          AS immobilisation,
  l."id"            AS depreciation_line_id,
  l."fiscalYear"    AS annee_plan,
  l."amount"        AS montant_plan,
  e."id"            AS journal_entry_id,
  e."piece",
  e."status"        AS statut_ecriture,
  COALESCE(SUM(CASE WHEN jl."accountId" = a."expenseAccountId" THEN jl."debit" - jl."credit" END), 0)      AS debit_dotation,
  COALESCE(SUM(CASE WHEN jl."accountId" = a."depreciationAccountId" THEN jl."credit" - jl."debit" END), 0) AS credit_amortissement,
  COALESCE(SUM(CASE WHEN jl."accountId" NOT IN (a."expenseAccountId", a."depreciationAccountId")
                    THEN jl."debit" + jl."credit" END), 0)                                                  AS autres_comptes
FROM "FixedAssetDepreciationLine" l
JOIN "FixedAsset" a   ON a."id" = l."fixedAssetId"
JOIN "JournalEntry" e ON e."id" = l."journalEntryId"
LEFT JOIN "JournalEntryLine" jl ON jl."journalEntryId" = e."id"
WHERE l."status" = 'POSTED'
GROUP BY a."societyId", a."id", a."name", l."id", l."fiscalYear", l."amount", e."id", e."piece", e."status"
HAVING floor(COALESCE(SUM(CASE WHEN jl."accountId" = a."expenseAccountId" THEN jl."debit" - jl."credit" END), 0) * 100 + 0.5)
         <> floor(l."amount" * 100 + 0.5)
    OR floor(COALESCE(SUM(CASE WHEN jl."accountId" = a."depreciationAccountId" THEN jl."credit" - jl."debit" END), 0) * 100 + 0.5)
         <> floor(l."amount" * 100 + 0.5)
    OR floor(COALESCE(SUM(CASE WHEN jl."accountId" NOT IN (a."expenseAccountId", a."depreciationAccountId")
                               THEN jl."debit" + jl."credit" END), 0) * 100 + 0.5) <> 0
ORDER BY a."societyId", a."name", l."fiscalYear";

-- 2) A364 — Factures fournisseurs liées à plusieurs immobilisations, avec le
--    cumul des bases amortissables comparé aux montants HT / TTC de la facture.
--    « depasse_ttc » = true : la facture est amortie plus d'une fois.
SELECT
  a."societyId",
  si."id"              AS supplier_invoice_id,
  si."supplierName",
  si."invoiceNumber",
  si."amountHT",
  si."amountTTC",
  COUNT(*)             AS nb_immobilisations,
  SUM(a."depreciableBase") AS cumul_bases,
  floor(SUM(a."depreciableBase") * 100 + 0.5) > floor(COALESCE(si."amountTTC", si."amountHT", 0) * 100 + 0.5) AS depasse_ttc,
  string_agg(a."name" || ' (' || a."id" || ', ' || a."depreciableBase" || ' €)', ' ; ' ORDER BY a."createdAt") AS immobilisations
FROM "FixedAsset" a
JOIN "SupplierInvoice" si ON si."id" = a."supplierInvoiceId"
GROUP BY a."societyId", si."id", si."supplierName", si."invoiceNumber", si."amountHT", si."amountTTC"
HAVING COUNT(*) > 1
ORDER BY depasse_ttc DESC, a."societyId", si."invoiceNumber";

-- 3) A365 — Dotations à générer (ou « POSTED » sans écriture) dont le jour de
--    fin de période tombe dans un exercice DÉJÀ CLÔTURÉ : la clôture les a
--    ignorées (exercice décalé) ; leur génération est désormais refusée.
SELECT
  fy."societyId",
  fy."year"                                                       AS exercice,
  (fy."startDate" AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/Paris')::date AS debut,
  (fy."endDate"   AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/Paris')::date AS fin,
  a."id"           AS fixed_asset_id,
  a."name"         AS immobilisation,
  l."id"           AS depreciation_line_id,
  l."periodEnd"::date AS fin_periode,
  l."status",
  l."amount"
FROM "FixedAssetDepreciationLine" l
JOIN "FixedAsset" a  ON a."id" = l."fixedAssetId"
JOIN "FiscalYear" fy ON fy."societyId" = a."societyId"
 AND l."periodEnd"::date BETWEEN (fy."startDate" AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/Paris')::date
                            AND (fy."endDate"   AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/Paris')::date
WHERE fy."isClosed" = true
  AND (l."status" = 'PLANNED' OR (l."status" = 'POSTED' AND l."journalEntryId" IS NULL))
ORDER BY fy."societyId", fy."year", a."name";

-- 4) A366 — Immobilisations sorties (DISPOSED / ARCHIVED) : dotations encore
--    prévues et dotations comptabilisées. Un statut de sortie écrasé en
--    FULLY_DEPRECIATED par l'ancien code n'est pas détectable en base (aucune
--    date de sortie) : à rapprocher des cessions connues de l'expert-comptable.
SELECT
  a."societyId",
  a."id"     AS fixed_asset_id,
  a."name"   AS immobilisation,
  a."status",
  a."updatedAt",
  COUNT(*) FILTER (WHERE l."status" = 'PLANNED') AS dotations_prevues,
  COUNT(*) FILTER (WHERE l."status" = 'POSTED')  AS dotations_comptabilisees,
  MAX(l."periodEnd") FILTER (WHERE l."status" = 'POSTED') AS derniere_dotation
FROM "FixedAsset" a
LEFT JOIN "FixedAssetDepreciationLine" l ON l."fixedAssetId" = a."id"
WHERE a."status" IN ('DISPOSED', 'ARCHIVED')
GROUP BY a."societyId", a."id", a."name", a."status", a."updatedAt"
ORDER BY a."societyId", a."name";

-- 5) A554 — Mise en service antérieure à l'acquisition (jour civil UTC, comme
--    l'application). Ces plans ne génèrent plus ni dotation ni sortie ; les
--    dotations déjà comptabilisées avant l'acquisition sont listées pour être
--    régularisées avec l'expert-comptable. Lecture seule, aucune reprise.
SELECT
  a."societyId",
  a."id"                       AS fixed_asset_id,
  a."name"                     AS immobilisation,
  a."acquisitionDate"::date    AS acquisition,
  a."serviceStartDate"::date   AS mise_en_service,
  a."status",
  COUNT(l."id") FILTER (WHERE l."status" = 'POSTED' AND l."periodEnd"::date < a."acquisitionDate"::date) AS dotations_comptabilisees_avant_acquisition,
  COALESCE(SUM(l."amount") FILTER (WHERE l."status" = 'POSTED' AND l."periodEnd"::date < a."acquisitionDate"::date), 0) AS montant_avant_acquisition
FROM "FixedAsset" a
LEFT JOIN "FixedAssetDepreciationLine" l ON l."fixedAssetId" = a."id"
WHERE a."serviceStartDate"::date < a."acquisitionDate"::date
GROUP BY a."societyId", a."id", a."name", a."acquisitionDate", a."serviceStartDate", a."status"
ORDER BY a."societyId", a."name";
