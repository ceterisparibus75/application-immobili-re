-- Marquage des paiements créés par le rapprochement bancaire (anomalie A09,
-- audit paiements du 17/12/2026).
--
-- FACULTATIF : le code déployé n'en dépend pas. Depuis le 17/12/2026, annuler
-- un rapprochement ne supprime un paiement que s'il porte le marqueur explicite
-- `Payment.notes = 'Paiement créé par le rapprochement bancaire'`
-- (RECONCILIATION_PAYMENT_NOTE, src/actions/bank-reconciliation-shared.ts),
-- posé à la création par « Rapprocher avec une facture » et par la ventilation.
-- Les paiements plus anciens n'ont pas ce marqueur : leur rapprochement annulé
-- les DÉTACHE seulement (la facture reste payée par un virement non rapproché).
--
-- Ce script pose le marqueur sur les paiements historiques qui ont toutes les
-- caractéristiques d'un paiement créé par le rapprochement, sans écart de temps :
-- mode « virement », aucune note, aucune écriture d'encaissement propre
-- (`payment:<id>`), date et référence identiques à celles de la transaction,
-- montant égal au montant rapproché, un seul rapprochement.
-- Contrôle de lecture du 17/12/2026 en production : 165 paiements concernés.
--
-- Idempotent (ne touche que les paiements sans note). Sans CONCURRENTLY.
-- À exécuter dans Supabase › SQL Editor seulement si l'on veut que l'annulation
-- de ces anciens rapprochements supprime aussi le paiement.

-- 1. Contrôle préalable (lecture seule)
-- SELECT count(*)
-- FROM "BankReconciliation" r
-- JOIN "Payment" p ON p.id = r."paymentId"
-- JOIN "BankTransaction" t ON t.id = r."transactionId"
-- WHERE p.method = 'virement' AND p.notes IS NULL
--   AND p."paidAt" = t."transactionDate"
--   AND p.reference IS NOT DISTINCT FROM t.reference
--   AND abs(p.amount - r.amount) < 0.005
--   AND NOT EXISTS (SELECT 1 FROM "JournalEntry" j WHERE j.reference = 'payment:' || p.id)
--   AND (SELECT count(*) FROM "BankReconciliation" r2 WHERE r2."paymentId" = p.id) = 1;

-- 2. Marquage
UPDATE "Payment" p
SET notes = 'Paiement créé par le rapprochement bancaire', "updatedAt" = now()
FROM "BankReconciliation" r, "BankTransaction" t
WHERE r."paymentId" = p.id
  AND t.id = r."transactionId"
  AND p.method = 'virement'
  AND p.notes IS NULL
  AND p."paidAt" = t."transactionDate"
  AND p.reference IS NOT DISTINCT FROM t.reference
  AND abs(p.amount - r.amount) < 0.005
  AND NOT EXISTS (SELECT 1 FROM "JournalEntry" j WHERE j.reference = 'payment:' || p.id)
  AND (SELECT count(*) FROM "BankReconciliation" r2 WHERE r2."paymentId" = p.id) = 1;

-- 3. Contrôle : attendu 165 paiements marqués (au 16/12/2026), 0 restant à marquer.
SELECT
  (SELECT count(*) FROM "Payment" WHERE notes = 'Paiement créé par le rapprochement bancaire') AS marques,
  (SELECT count(*) FROM "BankReconciliation" r JOIN "Payment" p ON p.id = r."paymentId" JOIN "BankTransaction" t ON t.id = r."transactionId"
    WHERE p.method = 'virement' AND p.notes IS NULL AND p."paidAt" = t."transactionDate"
      AND p.reference IS NOT DISTINCT FROM t.reference AND abs(p.amount - r.amount) < 0.005
      AND NOT EXISTS (SELECT 1 FROM "JournalEntry" j WHERE j.reference = 'payment:' || p.id)
      AND (SELECT count(*) FROM "BankReconciliation" r2 WHERE r2."paymentId" = p.id) = 1) AS restants;
