-- Suppression des écritures de vente passées à tort sur les quittances
-- (anomalie B1, audit fonctionnel du 14/12/2026).
--
-- Une quittance est un reçu : le produit est déjà constaté par l'écriture de
-- l'appel de loyer validé. L'écriture « invoice:<quittance>:validation »
-- doublait donc le chiffre d'affaires (32 écritures, ~97 K€ au 14/12/2026,
-- toutes en BROUILLON, non validées, sans numéro FEC, exercice 2026 ouvert).
--
-- Sûr : ne touche que les écritures en brouillon, non validées, sans numéro
-- FEC, rattachées à une facture de type QUITTANCE. Les lignes sont supprimées
-- en cascade ; une transaction bancaire éventuellement liée est détachée
-- (ON DELETE SET NULL). À exécuter APRÈS le déploiement du code corrigé,
-- sinon une nouvelle quittance recréerait une écriture.
--
-- Étape 1 — contrôle (doit afficher 32 lignes au 14/12/2026) :
SELECT s.name AS societe, je.piece, je."entryDate", je.status, je."isValidated", je."fecEcritureNum"
FROM "JournalEntry" je
JOIN "Invoice" i ON je.reference = 'invoice:' || i.id || ':validation' AND i."invoiceType" = 'QUITTANCE'
JOIN "Society" s ON s.id = je."societyId"
ORDER BY s.name, je."entryDate";

-- Étape 2 — suppression (renvoie le nombre de lignes supprimées) :
BEGIN;

WITH cibles AS (
  SELECT je.id
  FROM "JournalEntry" je
  JOIN "Invoice" i ON je.reference = 'invoice:' || i.id || ':validation' AND i."invoiceType" = 'QUITTANCE'
  WHERE je.status = 'BROUILLON'
    AND je."isValidated" = false
    AND je."fecEcritureNum" IS NULL
)
DELETE FROM "JournalEntry" je
USING cibles
WHERE je.id = cibles.id
RETURNING je.id, je.piece;

-- Étape 3 — vérification (doit renvoyer 0) :
SELECT count(*) AS ecritures_quittance_restantes
FROM "JournalEntry" je
JOIN "Invoice" i ON je.reference = 'invoice:' || i.id || ':validation' AND i."invoiceType" = 'QUITTANCE';

COMMIT;
