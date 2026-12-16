-- LECTURE SEULE — Comptes numérotés dont la classe enregistrée (« type »)
-- contredit le numéro (audit A561, 16/12/2026). Exemple : 706100 enregistré
-- en classe 4 par un import de plan comptable. Depuis le correctif, le bilan
-- de gestion, le résultat et les à-nouveaux classent un compte numéroté par
-- le premier chiffre de son numéro : ces comptes n'y changent plus rien. La
-- liste sert à repérer les à-nouveaux générés AVANT le correctif, qui ont pu
-- reporter un produit ou une charge (colonne lignes_an), et à corriger la fiche
-- si besoin. Aucune modification n'est faite par ce script.
SELECT
  s."name"                                          AS societe,
  a."code"                                          AS compte,
  a."label"                                         AS intitule,
  a."type"                                          AS classe_enregistree,
  left(btrim(a."code"), 1)                          AS classe_du_numero,
  COUNT(l."id")                                     AS lignes,
  COUNT(l."id") FILTER (WHERE e."journalType" = 'AN') AS lignes_an,
  ROUND(COALESCE(SUM(l."debit" - l."credit"), 0)::numeric, 2) AS solde
FROM "AccountingAccount" a
JOIN "Society" s ON s."id" = a."societyId"
LEFT JOIN "JournalEntryLine" l ON l."accountId" = a."id"
LEFT JOIN "JournalEntry" e ON e."id" = l."journalEntryId"
WHERE btrim(a."code") ~ '^[1-9]'
  AND left(btrim(a."type"), 1) IS DISTINCT FROM left(btrim(a."code"), 1)
GROUP BY s."name", a."code", a."label", a."type"
ORDER BY s."name", a."code";

-- LECTURE SEULE — Exercices dont le journal des à-nouveaux (AN) contient
-- plusieurs écritures (audit A562 : une pièce AN importée sans référence
-- interne, puis une génération, doublaient les soldes d'ouverture).
SELECT
  s."name"            AS societe,
  f."year"            AS exercice,
  COUNT(e."id")       AS ecritures_an,
  string_agg(COALESCE(e."piece", e."label") || ' (' || COALESCE(e."reference", 'sans référence') || ')', ' ; ' ORDER BY e."entryDate") AS pieces
FROM "JournalEntry" e
JOIN "Society" s ON s."id" = e."societyId"
JOIN "FiscalYear" f ON f."id" = e."fiscalYearId"
WHERE e."journalType" = 'AN'
GROUP BY s."name", f."year"
HAVING COUNT(e."id") > 1
ORDER BY s."name", f."year";
