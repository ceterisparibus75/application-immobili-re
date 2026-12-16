-- Appels de loyer automatiques : courriel « Brouillons prêts » à reprendre (audit A520, 16/12/2026).
-- Équivalent idempotent de scripts/20261216_brouillons_notification_a_reprendre.sql.
-- Colonne nullable sans défaut : ajout instantané (catalogue seulement, aucune
-- réécriture de "Invoice"). Aucune donnée modifiée : NULL = rien à reprendre.
-- Aucun index : la tâche quotidienne lit ces lignes une fois par jour.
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
END $$;

RESET lock_timeout;
