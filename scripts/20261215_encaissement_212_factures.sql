-- Statut « Encaissée » (fr:212) des factures émises (15/12/2026).
--
-- SUPER PDP tire l'e-reporting des paiements (art. 290 A de l'annexe II au CGI,
-- TVA exigible à l'encaissement pour les prestations de services) du statut
-- « Encaissée » envoyé par le vendeur. La tâche horaire sync-einvoices l'envoie
-- pour chaque facture transmise et entièrement payée, puis horodate l'envoi.
--
-- À exécuter dans Supabase › SQL Editor AVANT de déployer le code, en
-- production puis en développement. Additif et idempotent.

ALTER TABLE "Invoice" ADD COLUMN IF NOT EXISTS "einvoicePaymentReportedAt" TIMESTAMP(3);
ALTER TABLE "Invoice" ADD COLUMN IF NOT EXISTS "einvoicePaymentReportError" TEXT;

-- Contrôle : les deux colonnes doivent apparaître.
SELECT column_name, data_type
FROM information_schema.columns
WHERE table_name = 'Invoice'
  AND column_name IN ('einvoicePaymentReportedAt', 'einvoicePaymentReportError');
