-- LECTURE SEULE — Contrôles de l'audit A560 à A562 (16/12/2026, relecture du
-- 17/12/2026). Sociétés de démonstration (isDemo) et supprimées (isActive =
-- false, suppression logique) exclues. Aucune modification n'est faite.

-- 1. Comptes numérotés dont la classe enregistrée (« type ») n'est pas
-- exactement le premier chiffre du numéro (A561) : classe contraire
-- (706100 en « 4 ») ou classe à deux chiffres (611000 en « 61 »). Le bilan
-- de gestion, le résultat et les à-nouveaux classent désormais un compte
-- numéroté par son numéro ; d'autres écrans lisent encore la classe enregistrée
-- (voir CLAUDE.md, « À-nouveaux : règle de report… »). lignes_an : lignes du
-- journal des à-nouveaux, pour repérer des à-nouveaux générés avant le
-- correctif qui ont pu reporter un produit ou une charge.
SELECT
  s."id"                                            AS societe_id,
  s."name"                                          AS societe,
  a."code"                                          AS compte,
  a."label"                                         AS intitule,
  a."type"                                          AS classe_enregistree,
  left(btrim(a."code"), 1)                          AS classe_du_numero,
  CASE WHEN left(btrim(a."type"), 1) = left(btrim(a."code"), 1)
       THEN 'classe à plusieurs caractères' ELSE 'classe contraire au numéro' END AS anomalie,
  COUNT(l."id")                                     AS lignes,
  COUNT(l."id") FILTER (WHERE e."journalType" = 'AN') AS lignes_an,
  ROUND(COALESCE(SUM(l."debit" - l."credit"), 0)::numeric, 2) AS solde
FROM "AccountingAccount" a
JOIN "Society" s ON s."id" = a."societyId" AND s."isDemo" = false AND s."isActive" = true
LEFT JOIN "JournalEntryLine" l ON l."accountId" = a."id"
LEFT JOIN "JournalEntry" e ON e."id" = l."journalEntryId"
WHERE btrim(a."code") ~ '^[1-9]'
  AND btrim(a."type") IS DISTINCT FROM left(btrim(a."code"), 1)
GROUP BY s."id", s."name", a."code", a."label", a."type"
ORDER BY s."name", a."code";

-- 2. Comptes auxiliaires (code ne commençant pas par 1 à 9) SANS compte
-- collectif valide (relecture A560, scénario G) : la génération des
-- à-nouveaux refuse tout compte de ce type non soldé, quelle que soit sa
-- classe enregistrée (« 6 », héritée de l'ancien import du plan comptable,
-- en faisait une charge et son solde disparaissait). La liste de clôture
-- les signale aussi.
SELECT
  s."id"                                            AS societe_id,
  s."name"                                          AS societe,
  a."code"                                          AS compte,
  a."label"                                         AS intitule,
  a."type"                                          AS classe_enregistree,
  a."collectiveAccountCode"                         AS collectif,
  COUNT(l."id")                                     AS lignes,
  ROUND(COALESCE(SUM(l."debit" - l."credit"), 0)::numeric, 2) AS solde
FROM "AccountingAccount" a
JOIN "Society" s ON s."id" = a."societyId" AND s."isDemo" = false AND s."isActive" = true
LEFT JOIN "JournalEntryLine" l ON l."accountId" = a."id"
WHERE btrim(a."code") !~ '^[1-9]'
  AND (a."collectiveAccountCode" IS NULL
       OR regexp_replace(a."collectiveAccountCode", '\s', '', 'g') !~ '^[1-5][0-9]{2,9}$')
GROUP BY s."id", s."name", a."code", a."label", a."type", a."collectiveAccountCode"
ORDER BY s."name", a."code";

-- 3. Journal des à-nouveaux (AN) multiple par exercice (A562 : une pièce AN
-- importée sans référence interne, puis une génération, doublaient les soldes
-- d'ouverture). Une écriture AN sans exercice rattaché compte dans l'exercice
-- dont les bornes contiennent sa date (jour de Paris, fin incluse) ; si aucun
-- exercice ne la contient, elle est listée seule (exercice vide).
WITH an AS (
  SELECT e."id", e."societyId", e."piece", e."label", e."reference", e."entryDate",
         COALESCE(e."fiscalYearId", f."id") AS fy_id,
         e."fiscalYearId" IS NULL           AS sans_exercice
  FROM "JournalEntry" e
  LEFT JOIN "FiscalYear" f
    ON e."fiscalYearId" IS NULL
   AND f."societyId" = e."societyId"
   AND (e."entryDate" AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/Paris')::date
       BETWEEN (f."startDate" AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/Paris')::date
           AND (f."endDate" AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/Paris')::date
  WHERE e."journalType" = 'AN'
)
SELECT
  s."id"                                            AS societe_id,
  s."name"                                          AS societe,
  f."year"                                          AS exercice,
  COUNT(an."id")                                    AS ecritures_an,
  COUNT(an."id") FILTER (WHERE an.sans_exercice)    AS dont_sans_exercice,
  string_agg(COALESCE(an."piece", an."label") || ' (' || COALESCE(an."reference", 'sans référence') || ')',
             ' ; ' ORDER BY an."entryDate")         AS pieces
FROM an
JOIN "Society" s ON s."id" = an."societyId" AND s."isDemo" = false AND s."isActive" = true
LEFT JOIN "FiscalYear" f ON f."id" = an.fy_id
GROUP BY s."id", s."name", f."year"
HAVING COUNT(an."id") > 1 OR bool_or(an.fy_id IS NULL)
ORDER BY s."name", f."year";
