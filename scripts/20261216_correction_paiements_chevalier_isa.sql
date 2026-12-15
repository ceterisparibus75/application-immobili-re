-- Correction de deux paiements mal imputés (décision du 16/12/2026).
-- Idempotent : chaque étape ne s'applique que si la situation d'origine est encore là.
-- Aucune écriture comptable n'est modifiée : les écritures bancaires portent déjà le bon
-- montant total (1 400 € et 3 349,23 € crédités au compte du locataire).

BEGIN;

-- 1. Dr Jean-Marie CHEVALIER (MTG FRANCE INVEST) — virement réf. 738 du 02/06/2026 de 1 400 €
--    imputé en entier sur deux factures de 700 € (mai : MTGFINVES-2026-0003 ; juin : MTGFINVES-2026-0016).
--    → chaque paiement ramené à 700 €, le virement ventilé 700 € + 700 €.
UPDATE "Payment" SET amount = 700, "updatedAt" = now(),
  notes = coalesce(notes || E'\n', '') || 'Ramené de 1 400 € à 700 € le 16/12/2026 : virement réf. 738 ventilé sur mai et juin.'
WHERE id = 'cmpy8lu0j000004larkdyut1b' AND amount = 1400;

UPDATE "BankReconciliation" SET amount = 700
WHERE id = 'cmpy8lu4x000104la2tmjgol5' AND amount = 1400;

UPDATE "Payment" SET amount = 700, "isReconciled" = true, "updatedAt" = now(),
  notes = coalesce(notes || E'\n', '') || 'Ramené de 1 400 € à 700 € le 16/12/2026 : virement réf. 738 ventilé sur mai et juin.'
WHERE id = 'cmpy89379000004l46ntpi3bu' AND amount = 1400;

INSERT INTO "BankReconciliation" (id, "createdAt", "transactionId", "paymentId", amount, notes)
SELECT 'corr20261216chevalier', now(), 'cmpw8b5v3000405jiv1vt9itq', 'cmpy89379000004l46ntpi3bu', 700,
       'Correction du 16/12/2026 : seconde moitié du virement réf. 738'
WHERE NOT EXISTS (SELECT 1 FROM "BankReconciliation"
                  WHERE "transactionId" = 'cmpw8b5v3000405jiv1vt9itq' AND "paymentId" = 'cmpy89379000004l46ntpi3bu');

-- 2. ISA COSMETICS (MTG OI INVEST) — virement de 3 349,23 € du 05/05/2026 sur MTGOI-2026-0003 (3 334,15 €).
--    Trop-perçu de 15,08 € déduit de la prochaine échéance impayée : MTGOI-2026-0105 (décembre 2026).
UPDATE "Payment" SET amount = 3334.15, "updatedAt" = now(),
  notes = coalesce(notes || E'\n', '') || 'Ramené de 3 349,23 € à 3 334,15 € le 16/12/2026 : trop-perçu de 15,08 € déduit de MTGOI-2026-0105.'
WHERE id = 'cmp71cvre000404l8id12bbwj' AND amount = 3349.23;

UPDATE "BankReconciliation" SET amount = 3334.15
WHERE id = 'cmp71cvvl000504l8muf57kgs' AND amount = 3349.23;

INSERT INTO "Payment" (id, "createdAt", "updatedAt", "invoiceId", amount, "paidAt", method, reference, notes, "isReconciled")
SELECT 'corr20261216isapaiement', now(), now(), 'cmwiwyr8e000808js2w5snsci', 15.08, '2026-05-05 21:00:28.175', 'virement',
       'LOYER 12 RUE CONCORDE, 97438 SAINTE-MARIE',
       'Trop-perçu de 15,08 € du virement du 05/05/2026 (MTGOI-2026-0003) déduit de cette échéance — décision du 16/12/2026.', true
WHERE NOT EXISTS (SELECT 1 FROM "Payment" WHERE id = 'corr20261216isapaiement');

INSERT INTO "BankReconciliation" (id, "createdAt", "transactionId", "paymentId", amount, notes)
SELECT 'corr20261216isarappro', now(), 'cmp70eaqm00009f1avfjh7jgz', 'corr20261216isapaiement', 15.08,
       'Correction du 16/12/2026 : trop-perçu déduit de MTGOI-2026-0105'
WHERE NOT EXISTS (SELECT 1 FROM "BankReconciliation" WHERE id = 'corr20261216isarappro');

COMMIT;

-- Contrôle : attendu 700 / 700 / 3334.15 / 15.08, et la somme des rapprochements = montant de chaque virement.
SELECT i."invoiceNumber", p.amount AS paiement, i.status::text
FROM "Payment" p JOIN "Invoice" i ON i.id = p."invoiceId"
WHERE p.id IN ('cmpy8lu0j000004larkdyut1b','cmpy89379000004l46ntpi3bu','cmp71cvre000404l8id12bbwj','corr20261216isapaiement')
UNION ALL
SELECT 'virement ' || t.label, round(sum(br.amount)::numeric, 2)::float8, 'montant ' || t.amount
FROM "BankTransaction" t JOIN "BankReconciliation" br ON br."transactionId" = t.id
WHERE t.id IN ('cmpw8b5v3000405jiv1vt9itq','cmp70eaqm00009f1avfjh7jgz')
GROUP BY t.id, t.label, t.amount;
