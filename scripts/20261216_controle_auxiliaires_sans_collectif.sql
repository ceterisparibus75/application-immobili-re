-- LECTURE SEULE — Comptes auxiliaires (code ne commençant pas par un chiffre
-- de 1 à 9) sans compte collectif, avec leur nombre de lignes et leur solde
-- (décision du 16/12/2026, audit A390). À exécuter APRÈS
-- scripts/20261216_compte_collectif_auxiliaire.sql. Chaque compte listé se
-- rattache dans Comptabilité › Plan comptable › « Compte collectif » ; tant
-- qu'il ne l'est pas, le bilan de gestion le présente selon le sens de son
-- solde avec un avertissement.
SELECT
  s."name"                                     AS societe,
  a."code"                                     AS compte,
  a."label"                                    AS intitule,
  a."type"                                     AS classe_saisie,
  COUNT(l."id")                                AS lignes,
  ROUND(COALESCE(SUM(l."debit" - l."credit"), 0)::numeric, 2) AS solde
FROM "AccountingAccount" a
JOIN "Society" s ON s."id" = a."societyId"
LEFT JOIN "JournalEntryLine" l ON l."accountId" = a."id"
WHERE a."code" !~ '^[1-9]'
  AND (a."collectiveAccountCode" IS NULL OR btrim(a."collectiveAccountCode") = '')
GROUP BY s."name", a."code", a."label", a."type"
ORDER BY s."name", a."code";

-- LECTURE SEULE — Collectifs déjà enregistrés HORS classe 4 (relecture A389).
-- Depuis la relecture, l'import (plan comptable, grand livre / FEC) et le
-- plan comptable refusent un collectif hors classe 4 : ré-importer ces choix
-- serait refusé. Les comptes listés gardent leur classe au bilan ; à
-- rattacher à un collectif de tiers (411…, 401…) dans Comptabilité › Plan
-- comptable si leur présentation doit changer.
SELECT
  s."name"                  AS societe,
  a."code"                  AS compte,
  a."label"                 AS intitule,
  a."collectiveAccountCode" AS collectif,
  a."type"                  AS classe_saisie
FROM "AccountingAccount" a
JOIN "Society" s ON s."id" = a."societyId"
WHERE a."collectiveAccountCode" IS NOT NULL
  AND btrim(a."collectiveAccountCode") <> ''
  AND btrim(a."collectiveAccountCode") !~ '^4'
ORDER BY s."name", a."code";
