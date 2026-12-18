-- Appels de loyer automatiques : échec réel d'annonce d'un brouillon (17/12/2026) —
-- À EXÉCUTER AVANT LE DÉPLOIEMENT (Supabase › SQL Editor, base de production).
-- Équivalent de la migration Prisma 20261217090000_echec_annonce_brouillons
-- (idempotent : relançable sans effet). Suppose scripts/20261216_brouillons_notification_a_reprendre.sql
-- déjà exécuté (même table "Invoice").
--
-- « Colonne dédiée » (décision de l'utilisateur du 17/12/2026) : colonne nullable
-- "Invoice"."draftNotificationFailedAt", posée par la tâche generate-drafts après un
-- échec d'envoi réel du courriel « Brouillons prêts » ; elle seule déclenche le texte
-- « Le courriel précédent n'a pas pu être envoyé » (jamais après des jours sans
-- destinataire). Remise à NULL à l'annonce, au solde et à l'abandon.
-- Aucune reprise de données : NULL pour les brouillons existants (pas d'échec réel connu).
--
-- Verrou : ADD COLUMN prend un verrou ACCESS EXCLUSIVE bref sur "Invoice" (lectures
-- comprises) ; lock_timeout de 5 s, relancer le script s'il expire.
--
-- Contrôle après exécution (lecture seule) :
--   SELECT column_name, data_type, is_nullable FROM information_schema.columns
--   WHERE table_schema = current_schema() AND table_name = 'Invoice'
--     AND column_name = 'draftNotificationFailedAt';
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
