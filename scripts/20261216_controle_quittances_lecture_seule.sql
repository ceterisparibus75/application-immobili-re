-- Contrôle a posteriori des scripts 20261214_suppression_ecritures_quittances.sql
-- (audit A288) et 20261216_quittances_sans_paiement.sql (audit A289), tous deux déjà
-- exécutés en production puis neutralisés (16/12/2026).
--
-- LECTURE SEULE : uniquement des SELECT, aucune écriture, aucun verrou durable.
-- Exécutable à tout moment dans Supabase › SQL Editor ; le SQL Editor n'affiche que le
-- résultat de la dernière requête : exécuter chaque section séparément.
--
-- Résultat relevé en production le 16/12/2026 :
--   1. 0 écriture de quittance restante (suppression achevée, sans preuve sur l'exercice) ;
--   2. 0 paiement porté par une quittance ;
--   3. 138 quittances, toutes adossées à un appel de loyer UNIQUE intégralement payé
--      (section 3 : quittances_non_conformes = 0) ;
--   4. 0 rapprochement bancaire orphelin.
-- Un résultat nul sur une base vide ne prouve rien : comparer aux totaux affichés.
--
-- Portée (revue du 16/12/2026) : « 0 écriture de quittance restante » montre seulement
-- que la suppression est allée au bout ; il NE PROUVE PAS qu'aucune écriture d'un exercice
-- clos n'a été supprimée (une écriture supprimée ne laisse aucune trace ici). Seule
-- l'absence de rapprochement bancaire orphelin (section 4) est un indice qu'aucune
-- écriture liée à une transaction bancaire n'a été détachée. Pour une preuve, comparer
-- avec une sauvegarde antérieure au 14/12/2026 (exercice et lien bancaire des écritures
-- supprimées).

-- ─── 1. Écritures de quittance restantes (A288) — attendu : 0 ────────────────
SELECT count(*) AS ecritures_quittance_restantes
FROM "JournalEntry" je
JOIN "Invoice" i ON je.reference = 'invoice:' || i.id || ':validation' AND i."invoiceType" = 'QUITTANCE';

-- ─── 2. Paiements portés par une quittance (A289) — attendu : 0 ──────────────
SELECT count(*) AS paiements_de_quittance,
       COALESCE(round(sum(p.amount)::numeric, 2), 0) AS montant
FROM "Payment" p
JOIN "Invoice" q ON q.id = p."invoiceId" AND q."invoiceType" = 'QUITTANCE';

-- ─── 3. Chaque quittance adossée à un appel de loyer unique intégralement payé ─
-- Couverture CUMULÉE au centime : somme de tous les paiements de l'appel comparée à
-- son montant TTC (et non paiement par paiement, faille A289).
WITH quittances AS (
  SELECT q.id, q."invoiceNumber", q."societyId", q."tenantId", q."leaseId", q."periodStart", q."periodEnd", q.status
  FROM "Invoice" q
  WHERE q."invoiceType" = 'QUITTANCE' AND q.status <> 'ANNULEE'
),
appels AS (
  SELECT qt.id AS quittance_id, a.id AS appel_id, round(a."totalTTC"::numeric, 2) AS montant_appel,
         round(COALESCE((SELECT sum(ap.amount) FROM "Payment" ap WHERE ap."invoiceId" = a.id), 0)::numeric, 2) AS paye
  FROM quittances qt
  JOIN "Invoice" a
    ON a."societyId" = qt."societyId" AND a."tenantId" = qt."tenantId"
   AND a."leaseId" IS NOT DISTINCT FROM qt."leaseId" AND a."invoiceType" = 'APPEL_LOYER'
   AND a."periodStart" IS NOT DISTINCT FROM qt."periodStart" AND a."periodEnd" IS NOT DISTINCT FROM qt."periodEnd"
   AND a.status NOT IN ('BROUILLON', 'ANNULEE')
),
synthese AS (
  SELECT qt.id, qt."invoiceNumber", qt.status,
         count(ap.appel_id) AS nb_appels,
         bool_and(ap.paye >= ap.montant_appel - 0.01) AS appel_integralement_paye
  FROM quittances qt
  LEFT JOIN appels ap ON ap.quittance_id = qt.id
  GROUP BY qt.id, qt."invoiceNumber", qt.status
)
SELECT count(*) AS quittances,
       count(*) FILTER (WHERE nb_appels = 1 AND appel_integralement_paye) AS adossees_appel_unique_paye,
       count(*) FILTER (WHERE nb_appels = 0) AS sans_appel,
       count(*) FILTER (WHERE nb_appels > 1) AS plusieurs_appels,
       count(*) FILTER (WHERE nb_appels = 1 AND NOT appel_integralement_paye) AS appel_partiellement_paye,
       count(*) FILTER (WHERE NOT (nb_appels = 1 AND COALESCE(appel_integralement_paye, false))) AS quittances_non_conformes
FROM synthese;

-- 3 bis. Détail des quittances non conformes (attendu : aucune ligne).
WITH quittances AS (
  SELECT q.id, q."invoiceNumber", q."societyId", q."tenantId", q."leaseId", q."periodStart", q."periodEnd", q.status
  FROM "Invoice" q
  WHERE q."invoiceType" = 'QUITTANCE' AND q.status <> 'ANNULEE'
)
SELECT s.name AS societe, qt."invoiceNumber" AS quittance, qt.status, qt."periodStart", qt."periodEnd",
       string_agg(a."invoiceNumber" || ' (' || a.status || ', TTC ' || round(a."totalTTC"::numeric, 2) || ', payé ' ||
                  round(COALESCE((SELECT sum(ap.amount) FROM "Payment" ap WHERE ap."invoiceId" = a.id), 0)::numeric, 2) || ')', ', ') AS appels_de_loyer
FROM quittances qt
JOIN "Society" s ON s.id = qt."societyId"
LEFT JOIN "Invoice" a
  ON a."societyId" = qt."societyId" AND a."tenantId" = qt."tenantId"
 AND a."leaseId" IS NOT DISTINCT FROM qt."leaseId" AND a."invoiceType" = 'APPEL_LOYER'
 AND a."periodStart" IS NOT DISTINCT FROM qt."periodStart" AND a."periodEnd" IS NOT DISTINCT FROM qt."periodEnd"
 AND a.status NOT IN ('BROUILLON', 'ANNULEE')
GROUP BY s.name, qt.id, qt."invoiceNumber", qt.status, qt."periodStart", qt."periodEnd"
HAVING count(a.id) <> 1
    OR bool_or(round(COALESCE((SELECT sum(ap.amount) FROM "Payment" ap WHERE ap."invoiceId" = a.id), 0)::numeric, 2)
               < round(a."totalTTC"::numeric, 2) - 0.01)
ORDER BY s.name, qt."invoiceNumber";

-- ─── 4. Rapprochements bancaires orphelins — attendu : 0 ─────────────────────
-- Transaction marquée rapprochée qui n'est plus liée ni à un paiement
-- (BankReconciliation) ni à une écriture (journalEntryId détaché par ON DELETE SET NULL,
-- faille A288).
SELECT count(*) AS transactions_rapprochees_orphelines
FROM "BankTransaction" bt
WHERE bt."isReconciled" = true
  AND bt."journalEntryId" IS NULL
  AND NOT EXISTS (SELECT 1 FROM "BankReconciliation" br WHERE br."transactionId" = bt.id);

-- 4 bis. Détail (attendu : aucune ligne).
SELECT s.name AS societe, ba."accountName" AS compte, bt."transactionDate", bt.amount, bt.label
FROM "BankTransaction" bt
JOIN "BankAccount" ba ON ba.id = bt."bankAccountId"
JOIN "Society" s ON s.id = ba."societyId"
WHERE bt."isReconciled" = true
  AND bt."journalEntryId" IS NULL
  AND NOT EXISTS (SELECT 1 FROM "BankReconciliation" br WHERE br."transactionId" = bt.id)
ORDER BY s.name, bt."transactionDate";
