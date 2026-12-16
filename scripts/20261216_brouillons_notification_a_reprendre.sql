-- Appels de loyer automatiques (audit A516 à A520, 16/12/2026) — À EXÉCUTER AVANT LE DÉPLOIEMENT.
-- Équivalent de la migration Prisma 20261216380000_brouillons_notification_a_reprendre
-- (idempotent : relançable sans effet).
--
-- Relecture R13 : colonne "Lease"."rentCallNoticeKey" — signalements « à générer à la
-- main » déjà envoyés (au plus un courriel par bail tant qu'ils ne changent pas).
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
--     le créera, rétroactif). Sociétés de démonstration exclues ; jour d'ancrage
--     ramené au dernier jour du mois s'il le dépasse (31/04 → 30/04) :
--
--   WITH baux AS (
--     SELECT l."id", l."societyId", l."billingTerm",
--            (make_date(EXTRACT(YEAR FROM CURRENT_DATE)::int, l."billingAnchorMonth", 1)
--             + (LEAST(l."billingAnchorDay",
--                      EXTRACT(DAY FROM (make_date(EXTRACT(YEAR FROM CURRENT_DATE)::int, l."billingAnchorMonth", 1)
--                                        + INTERVAL '1 month - 1 day'))::int) - 1) * INTERVAL '1 day')::date AS ancre_annee
--     FROM "Lease" l
--     JOIN "Society" s ON s."id" = l."societyId" AND s."isDemo" = false
--     WHERE l."status" = 'EN_COURS' AND l."isThirdPartyManaged" = false
--       AND l."paymentFrequency" = 'ANNUEL'
--       AND l."billingAnchorMonth" BETWEEN 1 AND 12 AND l."billingAnchorDay" BETWEEN 1 AND 31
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
-- (b) Baux actifs sans aucun appel de loyer (ni période « facturée ailleurs ») :
--     tous reçoivent des brouillons rétroactifs depuis leur entrée ; au-delà de
--     3 mois (plafonne = true), seuls les 3 derniers mois, le reste est signalé :
--
--   SELECT l."id" AS bail, l."societyId", COALESCE(l."entryDate", l."startDate") AS entree, l."paymentFrequency",
--          COALESCE(l."entryDate", l."startDate") < CURRENT_DATE - INTERVAL '3 months' AS plafonne
--   FROM "Lease" l
--   JOIN "Society" s ON s."id" = l."societyId" AND s."isDemo" = false
--   WHERE l."status" = 'EN_COURS' AND l."isThirdPartyManaged" = false
--     AND COALESCE(l."entryDate", l."startDate") <= CURRENT_DATE + 15
--     AND NOT EXISTS (SELECT 1 FROM "Invoice" i WHERE i."leaseId" = l."id" AND i."invoiceType" = 'APPEL_LOYER')
--     AND NOT EXISTS (SELECT 1 FROM "InvoiceGenerationExclusion" e WHERE e."leaseId" = l."id")
--   ORDER BY plafonne DESC, l."societyId";
--
-- (c) Baux actifs dont la dernière pièce (ou période « facturée ailleurs ») s'achève
--     avant hier, avec le nombre estimé de périodes manquantes jusqu'à aujourd'hui
--     (la tâche les créera sans plafond de durée, 40 au plus par passage) :
--
--   WITH dernieres AS (
--     SELECT l."id", l."societyId", l."paymentFrequency",
--            GREATEST(
--              (SELECT MAX(i."periodEnd") FROM "Invoice" i WHERE i."leaseId" = l."id" AND i."invoiceType" = 'APPEL_LOYER'),
--              (SELECT MAX(e."periodEnd") FROM "InvoiceGenerationExclusion" e WHERE e."leaseId" = l."id")
--            )::date AS derniere_fin
--     FROM "Lease" l
--     JOIN "Society" s ON s."id" = l."societyId" AND s."isDemo" = false
--     WHERE l."status" = 'EN_COURS' AND l."isThirdPartyManaged" = false
--   )
--   SELECT d."id" AS bail, d."societyId", d.derniere_fin, d."paymentFrequency",
--          CEIL(((EXTRACT(YEAR FROM age(CURRENT_DATE, d.derniere_fin + 1)) * 12
--                 + EXTRACT(MONTH FROM age(CURRENT_DATE, d.derniere_fin + 1))) + 1)
--               / CASE d."paymentFrequency" WHEN 'TRIMESTRIEL' THEN 3 WHEN 'SEMESTRIEL' THEN 6 WHEN 'ANNUEL' THEN 12 ELSE 1 END
--          )::int AS periodes_manquantes_estimees
--   FROM dernieres d
--   WHERE d.derniere_fin IS NOT NULL AND d.derniere_fin < CURRENT_DATE - 1
--   ORDER BY periodes_manquantes_estimees DESC;
--
-- Verrous : à la première exécution, chaque ADD COLUMN prend un verrou ACCESS
-- EXCLUSIVE qui bloque aussi les LECTURES de "Invoice" puis de "Lease" pendant un
-- court instant ; l'index partiel ci-dessous (hors migrations Prisma, à créer par
-- ce script seulement) bloque les écritures de "Invoice" le temps de sa construction.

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
WHERE table_schema = current_schema()
  AND ((table_name = 'Invoice' AND column_name = 'draftNotificationPendingAt') OR (table_name = 'Lease' AND column_name = 'rentCallNoticeKey'));
SELECT indexname, indexdef FROM pg_indexes
WHERE schemaname = current_schema() AND indexname = 'Invoice_draftNotificationPendingAt_idx';
