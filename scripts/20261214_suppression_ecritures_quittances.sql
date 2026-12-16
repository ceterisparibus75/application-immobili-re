-- ⛔ SCRIPT NEUTRALISÉ (audit externe A288, 16/12/2026) — DÉJÀ EXÉCUTÉ, NE PAS REJOUER.
--
-- Exécuté en production avant le contrôle a posteriori du 16/12/2026. Le bloc DO
-- ci-dessous lève une exception dès la première instruction ; le script d'origine
-- est conservé plus bas DANS UN COMMENTAIRE, donc rien d'autre n'est exécutable,
-- y compris avec psql sans ON_ERROR_STOP.
--
-- Faille relevée par l'audit A288 : la suppression ne filtrait que le statut
-- brouillon, l'absence de validation et de numéro FEC. Elle ne vérifiait NI que
-- l'exercice de l'écriture est ouvert, NI l'absence de transaction bancaire liée
-- (détachée en silence par ON DELETE SET NULL), et l'aperçu préalable ne montrait
-- aucune de ces deux caractéristiques. Une écriture rattachée à un exercice clos
-- ou rapprochée aurait pu être supprimée.
--
-- Contrôle a posteriori (lecture seule, 16/12/2026) : 0 écriture de quittance
-- restante, 0 rapprochement bancaire orphelin. Le premier chiffre montre seulement que la
-- suppression est allée au bout, PAS qu'aucune écriture d'exercice clos n'a été
-- supprimée ; seule l'absence de rapprochement orphelin est un indice (aucune écriture
-- liée à une transaction bancaire détachée). Preuve complète : sauvegarde antérieure.
-- Requêtes : scripts/20261216_controle_quittances_lecture_seule.sql.
--
-- Toute nouvelle opération du même genre doit : exiger un exercice ouvert identifié
-- et concordant, écarter les écritures liées à une transaction bancaire pour revue
-- manuelle, figer les identifiants contrôlés et annuler la transaction en cas d'écart.
DO $$ BEGIN
  RAISE EXCEPTION 'Script 20261214_suppression_ecritures_quittances.sql déjà exécuté en production (contrôlé le 16/12/2026), ne pas rejouer : voir audit A288/A289 et scripts/20261216_controle_quittances_lecture_seule.sql';
END $$;

/* ═══ ORIGINAL CONSERVÉ POUR MÉMOIRE — NE PAS EXÉCUTER ═══════════════════════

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

═══ FIN DE L'ORIGINAL ════════════════════════════════════════════════════ */
