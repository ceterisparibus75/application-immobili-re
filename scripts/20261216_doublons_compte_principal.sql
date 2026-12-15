-- Suppression de 6 opérations en double sur le « Compte principal » (décision du 16/12/2026).
-- Chacune a été importée par fichier CSV en avril 2026 alors que la même opération (même date,
-- même montant) était déjà synchronisée par Qonto. On garde la ligne Qonto, on supprime la ligne
-- du fichier. Le solde du compte n'est pas modifié : il est fourni par Qonto.
-- Garde-fous : seule une ligne non rapprochée, sans écriture comptable ni lien de rapprochement,
-- et dont le double Qonto existe toujours, est supprimée. Relancer le script ne fait rien.

BEGIN;

DELETE FROM "BankTransaction" f
WHERE f."bankAccountId" = 'cmnkr76ug000104l4biwi5upg'
  AND f.id IN (
    'cmnyi9spz000904jsmk4xerq3', -- 14/01/2026  +30,46   CORUM EURION
    'cmnyi9ule000q04jsjte2owj5', -- 23/01/2026  -1156,00 DGFIP TVA
    'cmnyiergd002d04js6654k5d2', -- 05/02/2026  +1488,83 GARAGE VMS
    'cmnyiescf002k04js4worvm8i', -- 09/02/2026  +5629,13 MACE CLIMATISATION
    'cmnyiet0d002p04jsofeqeorl', -- 12/02/2026  +99,45   CORUM XL
    'cmnyievku003604js7233n34g'  -- 24/02/2026  -100,63  EDF
  )
  AND f."importBatch" LIKE 'csv-import-%'
  AND f."isReconciled" = false
  AND f."journalEntryId" IS NULL
  AND NOT EXISTS (SELECT 1 FROM "BankReconciliation" br WHERE br."transactionId" = f.id)
  AND EXISTS (
    SELECT 1 FROM "BankTransaction" s
    WHERE s."bankAccountId" = f."bankAccountId" AND s.id <> f.id AND s.amount = f.amount
      AND s."transactionDate"::date = f."transactionDate"::date
      AND s."importBatch" LIKE 'qonto-sync-%'
  );

COMMIT;

-- Contrôle : attendu 0 ligne restante parmi les 6.
SELECT count(*) AS doublons_restants FROM "BankTransaction"
WHERE id IN ('cmnyi9spz000904jsmk4xerq3','cmnyi9ule000q04jsjte2owj5','cmnyiergd002d04js6654k5d2',
             'cmnyiescf002k04js4worvm8i','cmnyiet0d002p04jsofeqeorl','cmnyievku003604js7233n34g');
