-- ⛔ SCRIPT NEUTRALISÉ (audit externe A289, 16/12/2026) — DÉJÀ EXÉCUTÉ, NE PAS REJOUER.
--
-- Exécuté en production avant le contrôle a posteriori du 16/12/2026. Le bloc DO
-- ci-dessous lève une exception dès la première instruction ; le script d'origine
-- est conservé plus bas DANS UN COMMENTAIRE, donc rien d'autre n'est exécutable,
-- y compris avec psql sans ON_ERROR_STOP.
--
-- Faille relevée par l'audit A289 : la couverture de l'appel de loyer était
-- comparée à CHAQUE paiement de quittance séparément, et non au cumul des paiements
-- supprimés. Exemple : appel de 1 000 € payé 500 €, quittance portant deux paiements
-- de 500 € → les deux étaient supprimés et la quittance passée PAYE alors que la
-- couverture n'atteignait que 500 € pour 1 000 € supprimés. L'unicité de l'appel de
-- loyer n'était pas vérifiée non plus, et la décision de supprimer un paiement se
-- confondait avec celle de solder la quittance.
--
-- Contrôle a posteriori (lecture seule, 16/12/2026) : 0 paiement porté par une
-- quittance, 138 quittances toutes adossées à un appel de loyer unique
-- intégralement payé, 0 rapprochement bancaire orphelin — aucun cas de couverture
-- utilisée deux fois. Requêtes : scripts/20261216_controle_quittances_lecture_seule.sql.
--
-- Toute nouvelle opération du même genre doit vérifier l'unicité de l'appel et la
-- couverture CUMULÉE au centime, isoler les paiements multiples, négatifs, rapprochés
-- ou déjà comptabilisés, et distinguer suppression du paiement et solde de la pièce.
DO $$ BEGIN
  RAISE EXCEPTION 'Script 20261216_quittances_sans_paiement.sql déjà exécuté en production (contrôlé le 16/12/2026), ne pas rejouer : voir audit A288/A289 et scripts/20261216_controle_quittances_lecture_seule.sql';
END $$;

/* ═══ ORIGINAL CONSERVÉ POUR MÉMOIRE — NE PAS EXÉCUTER ═══════════════════════

-- Quittances sans paiement propre (décision du 15/12/2026).
--
-- Une quittance est un reçu : elle constate le paiement de l'appel de loyer de
-- la même période. Jusqu'au 15/12/2026, sa génération créait un « Payment »
-- copie de ce paiement, ce qui doublait toute somme brute des paiements. Le
-- code ne crée plus ce paiement et ne le lit plus (règlements lus sur l'appel de
-- loyer, src/lib/receipt-payments.ts) : il fonctionne AVANT et APRÈS ce script,
-- qui peut donc être exécuté à tout moment après le déploiement.
--
-- Ce que fait le script :
--   1. supprime les paiements portés par une facture de type QUITTANCE,
--      UNIQUEMENT si l'appel de loyer correspondant (même société, même
--      locataire, même bail, même période, type APPEL_LOYER, ni brouillon ni annulé) a
--      lui-même des paiements couvrant le montant du paiement supprimé ;
--   2. ne supprime JAMAIS un paiement rattaché à un rapprochement bancaire
--      (« BankReconciliation », seule clé étrangère vers « Payment », en
--      ON DELETE CASCADE : le supprimer effacerait le rapprochement) ni un
--      paiement cité par une écriture comptable (référence contenant son
--      identifiant, ex. « payment:<id> ») ;
--   3. passe au statut PAYE les quittances dont le paiement a été supprimé et
--      qui étaient restées à un statut émis non soldé (VALIDEE, ENVOYEE…) :
--      une quittance est PAYE dès sa création.
--
-- Idempotent : une deuxième exécution ne trouve plus rien à supprimer.
-- Exécutable d'un bloc dans le SQL Editor de Supabase (une transaction) ; sans
-- CONCURRENTLY, sans DDL. Le SQL Editor n'affiche que le résultat de la
-- dernière requête : exécuter chaque section séparément pour lire les comptages.
--
-- Relevé en production le 15/12/2026 (lecture seule) : 142 quittances, 139
-- paiements de quittance (480 262,64 € au total), tous couverts par les
-- paiements de leur appel de loyer (139 appels PAYE), aucun rapproché, aucun
-- cité par une écriture ; 5 quittances non annulées restées VALIDEE (4) ou
-- ENVOYEE (1), 1 quittance annulée portant un paiement.

-- ─── Contrôle : paiements de quittance qui seront CONSERVÉS ─────────────────
-- (appel de loyer introuvable ou non couvert, rapprochement ou écriture liés).
-- À examiner à la main ; doit être vide au 15/12/2026.
WITH paiements_quittance AS (
  SELECT p.id AS payment_id, p.amount, p."paidAt", q.id AS quittance_id, q."invoiceNumber" AS quittance,
         q."societyId", q."tenantId", q."leaseId", q."periodStart", q."periodEnd"
  FROM "Payment" p
  JOIN "Invoice" q ON q.id = p."invoiceId" AND q."invoiceType" = 'QUITTANCE'
)
SELECT s.name AS societe, pq.quittance, pq.amount, pq."paidAt",
       EXISTS (SELECT 1 FROM "BankReconciliation" br WHERE br."paymentId" = pq.payment_id) AS rapproche,
       EXISTS (SELECT 1 FROM "JournalEntry" je WHERE je."societyId" = pq."societyId" AND je.reference LIKE '%' || pq.payment_id || '%') AS ecriture,
       (SELECT string_agg(a."invoiceNumber" || ' (' || a.status || ', payé ' ||
                COALESCE((SELECT sum(ap.amount) FROM "Payment" ap WHERE ap."invoiceId" = a.id), 0) || ')', ', ')
          FROM "Invoice" a
         WHERE a."societyId" = pq."societyId" AND a."tenantId" = pq."tenantId" AND a."leaseId" IS NOT DISTINCT FROM pq."leaseId" AND a."invoiceType" = 'APPEL_LOYER'
           AND a."periodStart" IS NOT DISTINCT FROM pq."periodStart" AND a."periodEnd" IS NOT DISTINCT FROM pq."periodEnd"
           AND a.status NOT IN ('BROUILLON', 'ANNULEE')) AS appels_de_loyer
FROM paiements_quittance pq
JOIN "Society" s ON s.id = pq."societyId"
WHERE EXISTS (SELECT 1 FROM "BankReconciliation" br WHERE br."paymentId" = pq.payment_id)
   OR EXISTS (SELECT 1 FROM "JournalEntry" je WHERE je."societyId" = pq."societyId" AND je.reference LIKE '%' || pq.payment_id || '%')
   OR NOT EXISTS (
     SELECT 1 FROM "Invoice" a
     WHERE a."societyId" = pq."societyId" AND a."tenantId" = pq."tenantId" AND a."leaseId" IS NOT DISTINCT FROM pq."leaseId" AND a."invoiceType" = 'APPEL_LOYER'
       AND a."periodStart" IS NOT DISTINCT FROM pq."periodStart" AND a."periodEnd" IS NOT DISTINCT FROM pq."periodEnd"
       AND a.status NOT IN ('BROUILLON', 'ANNULEE')
       AND COALESCE((SELECT sum(ap.amount) FROM "Payment" ap WHERE ap."invoiceId" = a.id), 0) >= pq.amount - 0.01
   )
ORDER BY s.name, pq.quittance;

-- ─── Avant : comptages ───────────────────────────────────────────────────────
SELECT
  (SELECT count(*) FROM "Invoice" WHERE "invoiceType" = 'QUITTANCE') AS quittances,
  (SELECT count(*) FROM "Payment" p JOIN "Invoice" q ON q.id = p."invoiceId" AND q."invoiceType" = 'QUITTANCE') AS paiements_de_quittance,
  (SELECT COALESCE(round(sum(p.amount)::numeric, 2), 0) FROM "Payment" p JOIN "Invoice" q ON q.id = p."invoiceId" AND q."invoiceType" = 'QUITTANCE') AS montant_paiements_de_quittance,
  (SELECT count(*) FROM "Invoice" WHERE "invoiceType" = 'QUITTANCE' AND status IN ('VALIDEE', 'ENVOYEE', 'EN_ATTENTE', 'EN_RETARD', 'PARTIELLEMENT_PAYE', 'RELANCEE', 'LITIGIEUX')) AS quittances_non_payees,
  (SELECT count(*) FROM "Payment") AS paiements_total,
  (SELECT count(*) FROM "BankReconciliation") AS rapprochements_total,
  (SELECT count(*) FROM "JournalEntry") AS ecritures_total;

-- ─── Suppression + statut PAYE ───────────────────────────────────────────────
WITH cibles AS (
  SELECT p.id AS payment_id, q.id AS quittance_id
  FROM "Payment" p
  JOIN "Invoice" q ON q.id = p."invoiceId" AND q."invoiceType" = 'QUITTANCE'
  WHERE NOT EXISTS (SELECT 1 FROM "BankReconciliation" br WHERE br."paymentId" = p.id)
    AND NOT EXISTS (SELECT 1 FROM "JournalEntry" je WHERE je."societyId" = q."societyId" AND je.reference LIKE '%' || p.id || '%')
    AND EXISTS (
      SELECT 1 FROM "Invoice" a
      WHERE a."societyId" = q."societyId" AND a."tenantId" = q."tenantId" AND a."leaseId" IS NOT DISTINCT FROM q."leaseId" AND a."invoiceType" = 'APPEL_LOYER'
        AND a."periodStart" IS NOT DISTINCT FROM q."periodStart" AND a."periodEnd" IS NOT DISTINCT FROM q."periodEnd"
        AND a.status NOT IN ('BROUILLON', 'ANNULEE')
        AND COALESCE((SELECT sum(ap.amount) FROM "Payment" ap WHERE ap."invoiceId" = a.id), 0) >= p.amount - 0.01
    )
),
supprimes AS (
  DELETE FROM "Payment" p
  USING cibles c
  WHERE p.id = c.payment_id
  RETURNING p.id, p."invoiceId"
),
passees_payees AS (
  UPDATE "Invoice" q
  SET status = 'PAYE', "updatedAt" = now()
  WHERE q.id IN (SELECT "invoiceId" FROM supprimes)
    AND q.status IN ('VALIDEE', 'ENVOYEE', 'EN_ATTENTE', 'EN_RETARD', 'PARTIELLEMENT_PAYE', 'RELANCEE', 'LITIGIEUX')
  RETURNING q.id
)
SELECT (SELECT count(*) FROM supprimes) AS paiements_supprimes,
       (SELECT count(*) FROM passees_payees) AS quittances_passees_payees;

-- ─── Après : vérification ────────────────────────────────────────────────────
-- paiements_de_quittance_restants = nombre de lignes du contrôle de tête (0 au
-- 15/12/2026) ; rapprochements_total et ecritures_total inchangés.
SELECT
  (SELECT count(*) FROM "Payment" p JOIN "Invoice" q ON q.id = p."invoiceId" AND q."invoiceType" = 'QUITTANCE') AS paiements_de_quittance_restants,
  (SELECT count(*) FROM "Invoice" WHERE "invoiceType" = 'QUITTANCE' AND status IN ('VALIDEE', 'ENVOYEE', 'EN_ATTENTE', 'EN_RETARD', 'PARTIELLEMENT_PAYE', 'RELANCEE', 'LITIGIEUX')) AS quittances_non_payees,
  (SELECT count(*) FROM "Payment") AS paiements_total,
  (SELECT count(*) FROM "BankReconciliation") AS rapprochements_total,
  (SELECT count(*) FROM "JournalEntry") AS ecritures_total;

═══ FIN DE L'ORIGINAL ════════════════════════════════════════════════════ */
