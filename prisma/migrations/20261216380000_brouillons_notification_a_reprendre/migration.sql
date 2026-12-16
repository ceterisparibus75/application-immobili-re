-- Appels de loyer automatiques : courriel « Brouillons prêts » à reprendre (audit A520, 16/12/2026).
-- Équivalent idempotent de scripts/20261216_brouillons_notification_a_reprendre.sql.
-- Colonne nullable sans défaut : ajout instantané (catalogue seulement, aucune
-- réécriture de "Invoice"). Aucune donnée modifiée : NULL = rien à reprendre.
-- Index partiel "Invoice_draftNotificationPendingAt_idx" (lignes marquées seulement),
-- non CONCURRENTLY : écritures de "Invoice" bloquées pendant sa construction.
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

  -- Index partiel de la reprise du courriel (revue R12) : seules les lignes
  -- marquées y figurent. Construction non CONCURRENTLY (interdit dans un bloc
  -- DO) : écritures de "Invoice" bloquées le temps de la construction.
  IF to_regclass('"Invoice_draftNotificationPendingAt_idx"') IS NULL THEN
    EXECUTE 'CREATE INDEX "Invoice_draftNotificationPendingAt_idx" ON "Invoice" ("draftNotificationPendingAt") WHERE "draftNotificationPendingAt" IS NOT NULL';
  END IF;
END $$;

RESET lock_timeout;
