-- Appels de loyer automatiques : échec réel d'annonce d'un brouillon (« Colonne dédiée »,
-- décision de l'utilisateur du 17/12/2026, relecture R19).
-- Équivalent idempotent de scripts/20261217_echec_annonce_brouillons.sql.
-- Colonne nullable sans défaut "Invoice"."draftNotificationFailedAt" : posée après un
-- échec d'envoi réel du courriel « Brouillons prêts », remise à NULL à l'annonce, au
-- solde et à l'abandon. Ajout de catalogue seulement, sans réécriture ; à la première
-- exécution, ADD COLUMN prend un verrou ACCESS EXCLUSIVE bref sur "Invoice", qui bloque
-- aussi les LECTURES le temps de l'ajout (lock_timeout 5s). Aucune donnée modifiée :
-- NULL pour les brouillons existants = pas d'échec réel connu.
-- Migration listée dans FAILED_CANDIDATES de scripts/prisma-migrate-safe.sh.
SET lock_timeout = '5s';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'Invoice' AND column_name = 'draftNotificationFailedAt'
  ) THEN
    ALTER TABLE "Invoice" ADD COLUMN "draftNotificationFailedAt" TIMESTAMP(3);
  END IF;
END $$;

RESET lock_timeout;
