-- File d'envoi du statut « Encaissée » (fr:212) : nouveaux essais avec recul
-- par facture (audit Codex du 17/12/2026, A111 et A112).
--
-- Avant, une erreur temporaire (429, 5xx, réseau) laissait la facture en tête
-- de la file : 200 factures en échec persistant occupaient tout le lot de la
-- tâche horaire et les suivantes n'étaient jamais présentées.
-- Désormais :
--   "einvoicePaymentReportAttempts" = nombre d'essais en échec temporaire ;
--   "einvoicePaymentReportNextAt"   = date avant laquelle la facture n'est pas
--                                     représentée (recul 1 h, 2 h, 4 h… 7 jours).
-- Au-delà de 10 essais, l'envoi est abandonné et signalé dans
-- "einvoicePaymentReportError" (colonne existante, script du 15/12/2026).
--
-- À exécuter dans Supabase › SQL Editor AVANT de déployer le code, en
-- production puis en développement. Additif et idempotent (aucun index).

ALTER TABLE "Invoice" ADD COLUMN IF NOT EXISTS "einvoicePaymentReportAttempts" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Invoice" ADD COLUMN IF NOT EXISTS "einvoicePaymentReportNextAt" TIMESTAMP(3);

-- Contrôle : les deux colonnes doivent apparaître.
SELECT column_name, data_type, column_default
FROM information_schema.columns
WHERE table_name = 'Invoice'
  AND column_name IN ('einvoicePaymentReportAttempts', 'einvoicePaymentReportNextAt');
