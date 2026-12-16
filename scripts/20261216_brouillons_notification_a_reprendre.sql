-- Appels de loyer automatiques (audit A516 à A520, 16/12/2026) — À EXÉCUTER AVANT LE DÉPLOIEMENT.
-- Équivalent de la migration Prisma 20261216380000_brouillons_notification_a_reprendre
-- (idempotent : relançable sans effet).
--
-- A520 : colonne "Invoice"."draftNotificationPendingAt" — brouillon créé par la tâche
-- generate-drafts dont le courriel « Brouillons prêts » n'a pas été accepté ; la
-- tâche le reprend à chaque passage. NULL = rien à reprendre (aucune reprise de
-- données : les brouillons existants ne sont pas réannoncés).
--
-- A516 : aucun index unique. Les doublons sont évités par un verrou consultatif par
-- bail (pg_advisory_xact_lock) et une nouvelle lecture sous ce verrou. Contrôle en
-- lecture seule des doublons déjà présents (à lancer pour information, ne modifie rien) :
--
--   SELECT "societyId", "leaseId", "tenantId", "periodStart", "periodEnd",
--          COUNT(*) AS nb, ARRAY_AGG("id" ORDER BY "createdAt") AS ids,
--          ARRAY_AGG("status"::text ORDER BY "createdAt") AS statuts
--   FROM "Invoice"
--   WHERE "invoiceType" = 'APPEL_LOYER' AND "status" <> 'ANNULEE' AND "leaseId" IS NOT NULL
--   GROUP BY "societyId", "leaseId", "tenantId", "periodStart", "periodEnd"
--   HAVING COUNT(*) > 1
--   ORDER BY "periodStart" DESC;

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

-- Vérification
SELECT column_name, data_type, is_nullable
FROM information_schema.columns
WHERE table_schema = current_schema() AND table_name = 'Invoice' AND column_name = 'draftNotificationPendingAt';
