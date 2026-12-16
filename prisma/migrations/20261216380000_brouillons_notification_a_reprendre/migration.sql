-- Appels de loyer automatiques : courriel « Brouillons prêts » à reprendre (audit A520, 16/12/2026).
-- Équivalent idempotent de scripts/20261216_brouillons_notification_a_reprendre.sql.
-- Colonnes nullables sans défaut : "Invoice"."draftNotificationPendingAt" (A520) et
-- "Lease"."rentCallNoticeKey" (relecture R13). Ajout de catalogue seulement, sans
-- réécriture ; à la première exécution, ADD COLUMN prend un verrou ACCESS EXCLUSIVE
-- qui bloque aussi les LECTURES de la table pendant un court instant (lock_timeout 5s).
-- Aucune donnée modifiée : NULL = rien à reprendre, rien de signalé.
-- L'index partiel "Invoice_draftNotificationPendingAt_idx" reste HORS migration (règle
-- des index partiels, non décrits par le schéma Prisma) : script SQL seulement.
-- Migration listée dans FAILED_CANDIDATES de scripts/prisma-migrate-safe.sh.
SET lock_timeout = '5s';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'Invoice' AND column_name = 'draftNotificationPendingAt'
  ) THEN
    ALTER TABLE "Invoice" ADD COLUMN "draftNotificationPendingAt" TIMESTAMP(3);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'Lease' AND column_name = 'rentCallNoticeKey'
  ) THEN
    ALTER TABLE "Lease" ADD COLUMN "rentCallNoticeKey" TEXT;
  END IF;
END $$;

RESET lock_timeout;
