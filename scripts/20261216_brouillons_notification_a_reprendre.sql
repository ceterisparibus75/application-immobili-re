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
--
-- Décision du 16/12/2026 (« Création automatique » des échéances passées) —
-- contrôles en lecture seule à lancer AVANT le déploiement, pour mesurer ce que
-- la tâche créera au premier passage :
--
-- (a) Baux annuels à échéance fixée (ancrage) sans appel actif couvrant le cycle
--     en cours (l'ancien calcul a pu manquer le cycle à terme à échoir ; la tâche
--     le créera, rétroactif) :
--
--   WITH baux AS (
--     SELECT l."id", l."societyId", l."billingTerm", l."billingAnchorMonth", l."billingAnchorDay",
--            make_date(EXTRACT(YEAR FROM CURRENT_DATE)::int, l."billingAnchorMonth", l."billingAnchorDay") AS ancre_annee
--     FROM "Lease" l
--     WHERE l."status" = 'EN_COURS' AND l."isThirdPartyManaged" = false
--       AND l."paymentFrequency" = 'ANNUEL' AND l."billingAnchorMonth" IS NOT NULL AND l."billingAnchorDay" IS NOT NULL
--   ), cycles AS (
--     SELECT b.*,
--            CASE WHEN CURRENT_DATE >= b.ancre_annee THEN b.ancre_annee ELSE (b.ancre_annee - INTERVAL '1 year')::date END AS debut_cycle
--     FROM baux b
--   )
--   SELECT c."id" AS bail, c."societyId", c."billingTerm", c.debut_cycle,
--          (c.debut_cycle + INTERVAL '1 year' - INTERVAL '1 day')::date AS fin_cycle
--   FROM cycles c
--   WHERE NOT EXISTS (
--     SELECT 1 FROM "Invoice" i
--     WHERE i."leaseId" = c."id" AND i."invoiceType" = 'APPEL_LOYER' AND i."status" <> 'ANNULEE'
--       AND i."periodStart"::date <= c.debut_cycle + INTERVAL '1 year' - INTERVAL '1 day'
--       AND i."periodEnd"::date >= c.debut_cycle
--   )
--   ORDER BY c."societyId", c."id";
--
-- (b) Baux actifs sans aucun appel de loyer dont l'entrée remonte à plus de 3 mois
--     (la tâche créera les 3 derniers mois, rétroactifs, et signalera le reste) :
--
--   SELECT l."id" AS bail, l."societyId", COALESCE(l."entryDate", l."startDate") AS entree, l."paymentFrequency"
--   FROM "Lease" l
--   JOIN "Society" s ON s."id" = l."societyId" AND s."isDemo" = false
--   WHERE l."status" = 'EN_COURS' AND l."isThirdPartyManaged" = false
--     AND COALESCE(l."entryDate", l."startDate") < CURRENT_DATE - INTERVAL '3 months'
--     AND NOT EXISTS (SELECT 1 FROM "Invoice" i WHERE i."leaseId" = l."id" AND i."invoiceType" = 'APPEL_LOYER')
--   ORDER BY l."societyId";
--
-- (c) Baux actifs dont la dernière pièce s'achève avant hier (la tâche complétera
--     depuis la période qui suit, sans plafond de durée) :
--
--   SELECT l."id" AS bail, l."societyId", MAX(i."periodEnd") AS derniere_fin, l."paymentFrequency"
--   FROM "Lease" l
--   JOIN "Society" s ON s."id" = l."societyId" AND s."isDemo" = false
--   JOIN "Invoice" i ON i."leaseId" = l."id" AND i."invoiceType" = 'APPEL_LOYER'
--   WHERE l."status" = 'EN_COURS' AND l."isThirdPartyManaged" = false
--   GROUP BY l."id", l."societyId", l."paymentFrequency"
--   HAVING MAX(i."periodEnd")::date < CURRENT_DATE - 1
--   ORDER BY derniere_fin;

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

-- Vérification
SELECT column_name, data_type, is_nullable
FROM information_schema.columns
WHERE table_schema = current_schema() AND table_name = 'Invoice' AND column_name = 'draftNotificationPendingAt';
SELECT indexname, indexdef FROM pg_indexes
WHERE schemaname = current_schema() AND indexname = 'Invoice_draftNotificationPendingAt_idx';
