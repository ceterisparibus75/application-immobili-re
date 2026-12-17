-- REPRISE DE DONNÉES — Classe enregistrée des comptes numérotés remise au
-- premier chiffre du numéro (décision du 17/12/2026, « Corriger les données »,
-- audit A561). À exécuter par l'utilisateur dans l'éditeur SQL de Supabase.
-- Idempotent : une seconde exécution ne modifie plus aucune ligne.
--
-- Périmètre : comptes dont le code (espaces retirés aux extrémités) commence
-- par un chiffre de 1 à 9 ET dont la classe enregistrée (« type ») n'est pas
-- exactement ce chiffre (706100 en « 4 », 611000 en « 61 », 801000 en « 6 »).
-- Exclus : comptes auxiliaires (code non numéroté, ou classe « AUX »).
-- Toutes les sociétés sont concernées, démonstration comprise (correction
-- sans effet de bord). Aucune écriture n'est modifiée : seule la fiche du
-- compte change. Après la reprise, les écrans qui lisent la classe enregistrée
-- (balance, revue des comptes, immobilisations, factures fournisseurs,
-- recatégorisation de trésorerie, édition d'écriture) donnent la même classe
-- que le bilan de gestion et les à-nouveaux.

-- 1. CONTRÔLE (lecture seule) — à lancer d'abord : comptes qui seront corrigés.
SELECT
  s."id"                     AS societe_id,
  s."name"                   AS societe,
  s."isDemo"                 AS demonstration,
  s."isActive"               AS active,
  a."id"                     AS compte_id,
  a."code"                   AS compte,
  a."label"                  AS intitule,
  a."type"                   AS classe_enregistree,
  left(btrim(a."code"), 1)   AS classe_corrigee
FROM "AccountingAccount" a
JOIN "Society" s ON s."id" = a."societyId"
WHERE btrim(a."code") ~ '^[1-9]'
  AND a."type" IS DISTINCT FROM 'AUX'
  AND a."type" IS DISTINCT FROM left(btrim(a."code"), 1)
ORDER BY s."name", a."code";

-- 2. MISE À JOUR — dans une transaction, attente de verrou limitée à 5 s.
BEGIN;
SET lock_timeout = '5s';
UPDATE "AccountingAccount" a
SET "type" = left(btrim(a."code"), 1),
    "updatedAt" = now()
WHERE btrim(a."code") ~ '^[1-9]'
  AND a."type" IS DISTINCT FROM 'AUX'
  AND a."type" IS DISTINCT FROM left(btrim(a."code"), 1);
COMMIT;
RESET lock_timeout;

-- 3. VÉRIFICATION (lecture seule) — doit renvoyer 0.
SELECT COUNT(*) AS comptes_restant_a_corriger
FROM "AccountingAccount" a
WHERE btrim(a."code") ~ '^[1-9]'
  AND a."type" IS DISTINCT FROM 'AUX'
  AND a."type" IS DISTINCT FROM left(btrim(a."code"), 1);
