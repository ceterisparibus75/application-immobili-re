-- Solde du compte locataire figé au premier envoi de la facture (idempotent).
-- NULL pour les brouillons, les factures non envoyées et les envois antérieurs
-- à cette migration : le solde est alors recalculé à l'instant présent.

ALTER TABLE "Invoice" ADD COLUMN IF NOT EXISTS "previousBalanceSnapshot" DOUBLE PRECISION;
ALTER TABLE "Invoice" ADD COLUMN IF NOT EXISTS "previousBalanceSnapshotAt" TIMESTAMP(3);
