-- REPRISE DE DONNÉES — Classe enregistrée (« type ») des comptes remise à la
-- classe qui découle du numéro ou du compte collectif (décision du 17/12/2026,
-- « Corriger les données », audit A561, relectures R15 et R17). À exécuter
-- par l'utilisateur dans l'éditeur SQL de Supabase. Idempotent : une seconde
-- exécution ne modifie plus aucune ligne.
--
-- Deux cas corrigés, avec la règle de l'application (`storedAccountType`) :
--   A. compte NUMÉROTÉ (code commençant par un chiffre de 1 à 9 une fois
--      retirés les blancs de début et de fin) dont la classe n'est pas
--      exactement ce chiffre : 706100 en « 4 », 611000 en « 61 », 801000 en
--      « 6 », et aussi 411999 en « AUX » (un compte numéroté n'est jamais un
--      auxiliaire) ;
--   B. compte AUXILIAIRE (code non numéroté) rattaché à un compte collectif
--      valide (3 à 10 chiffres, classe 1 à 5, blancs retirés) dont la classe
--      n'est pas celle du collectif : LOC001 rattaché à 411000 mais en « 6 ».
-- Blancs retirés comme dans l'application (`trim()` et `\s` de JavaScript) :
-- espace, tabulation, retour à la ligne, espace insécable (U+00A0, U+202F),
-- autres espaces Unicode et indicateur d'ordre des octets (U+FEFF) — et pas
-- seulement l'espace ordinaire de `btrim` (relecture R17 : « \t706100 » de
-- classe « 4 » restait non corrigé).
-- Non modifié : auxiliaire SANS collectif valide (« AUX » ou autre). Les
-- à-nouveaux le refusent et la clôture l'annonce : il se rattache à un
-- collectif dans Comptabilité › Plan comptable.
-- Toutes les sociétés, démonstration comprise. Aucune écriture n'est modifiée :
-- seule la fiche du compte change (le code n'est pas réécrit). Après la
-- reprise, les écrans qui lisent la classe enregistrée (balance, revue des
-- comptes, immobilisations, factures fournisseurs, recatégorisation de
-- trésorerie, édition d'écriture) donnent la même classe que le bilan de
-- gestion et les à-nouveaux.

-- 1. CONTRÔLE (lecture seule) — à lancer d'abord : comptes qui seront corrigés.
WITH cible AS (
  SELECT a."id",
         CASE
           WHEN regexp_replace(a."code", '^[[:space:]\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+|[[:space:]\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+$', '', 'g') ~ '^[1-9]' THEN left(regexp_replace(a."code", '^[[:space:]\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+|[[:space:]\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+$', '', 'g'), 1)
           WHEN regexp_replace(COALESCE(a."collectiveAccountCode", ''), '[[:space:]\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]', '', 'g') ~ '^[1-5][0-9]{2,9}$' THEN left(regexp_replace(COALESCE(a."collectiveAccountCode", ''), '[[:space:]\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]', '', 'g'), 1)
         END AS classe_attendue,
         CASE WHEN regexp_replace(a."code", '^[[:space:]\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+|[[:space:]\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+$', '', 'g') ~ '^[1-9]' THEN 'A. compte numéroté' ELSE 'B. auxiliaire rattaché' END AS cas
  FROM "AccountingAccount" a
)
SELECT
  s."id"                     AS societe_id,
  s."name"                   AS societe,
  s."isDemo"                 AS demonstration,
  s."isActive"               AS active,
  a."id"                     AS compte_id,
  a."code"                   AS compte,
  a."label"                  AS intitule,
  a."collectiveAccountCode"  AS collectif,
  a."type"                   AS classe_enregistree,
  c.classe_attendue          AS classe_corrigee,
  c.cas                      AS cas
FROM "AccountingAccount" a
JOIN cible c ON c."id" = a."id"
JOIN "Society" s ON s."id" = a."societyId"
WHERE c.classe_attendue IS NOT NULL
  AND a."type" IS DISTINCT FROM c.classe_attendue
ORDER BY s."name", a."code";

-- 2. MISE À JOUR — dans une transaction, attente de verrou limitée à 5 s.
BEGIN;
SET lock_timeout = '5s';
-- A. Comptes numérotés (classe « AUX » comprise).
UPDATE "AccountingAccount" a
SET "type" = left(regexp_replace(a."code", '^[[:space:]\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+|[[:space:]\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+$', '', 'g'), 1),
    "updatedAt" = now()
WHERE regexp_replace(a."code", '^[[:space:]\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+|[[:space:]\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+$', '', 'g') ~ '^[1-9]'
  AND a."type" IS DISTINCT FROM left(regexp_replace(a."code", '^[[:space:]\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+|[[:space:]\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+$', '', 'g'), 1);
-- B. Auxiliaires rattachés à un collectif valide.
UPDATE "AccountingAccount" a
SET "type" = left(regexp_replace(COALESCE(a."collectiveAccountCode", ''), '[[:space:]\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]', '', 'g'), 1),
    "updatedAt" = now()
WHERE regexp_replace(a."code", '^[[:space:]\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+|[[:space:]\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+$', '', 'g') !~ '^[1-9]'
  AND regexp_replace(COALESCE(a."collectiveAccountCode", ''), '[[:space:]\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]', '', 'g') ~ '^[1-5][0-9]{2,9}$'
  AND a."type" IS DISTINCT FROM left(regexp_replace(COALESCE(a."collectiveAccountCode", ''), '[[:space:]\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]', '', 'g'), 1);
COMMIT;
RESET lock_timeout;

-- 3. VÉRIFICATION (lecture seule) — doit renvoyer 0.
SELECT COUNT(*) AS comptes_restant_a_corriger
FROM "AccountingAccount" a
WHERE (regexp_replace(a."code", '^[[:space:]\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+|[[:space:]\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+$', '', 'g') ~ '^[1-9]' AND a."type" IS DISTINCT FROM left(regexp_replace(a."code", '^[[:space:]\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+|[[:space:]\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+$', '', 'g'), 1))
   OR (regexp_replace(a."code", '^[[:space:]\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+|[[:space:]\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+$', '', 'g') !~ '^[1-9]'
       AND regexp_replace(COALESCE(a."collectiveAccountCode", ''), '[[:space:]\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]', '', 'g') ~ '^[1-5][0-9]{2,9}$'
       AND a."type" IS DISTINCT FROM left(regexp_replace(COALESCE(a."collectiveAccountCode", ''), '[[:space:]\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]', '', 'g'), 1));
