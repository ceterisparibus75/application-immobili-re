-- Révisions de loyer v2 (idempotent).
--
-- * RentRevision : statut (PROPOSEE / VALIDEE / REJETEE / RENONCEE), échéance
--   couverte (scheduledDate), trimestres structurés, source, auteur, preuve de
--   notification et motif de rejet. isValidated est conservé en miroir de
--   status = 'VALIDEE' pour les lecteurs historiques (facturation…).
-- * Lease : régime d'indexation, indice initial figé, drapeau PME, mode de
--   comparaison d'indice, dernier contrôle du cron.
-- * Lot : classe DPE (gel des loyers F/G).
-- * Index unique partiel : une seule révision PROPOSEE par bail.
--
-- Backfill : statut depuis isValidated, scheduledDate = effectiveDate,
-- trimestres relus depuis la formule ("[T3 2025]"), indice initial du bail.
-- Les éventuels doublons de propositions en attente (antérieurs à l'index
-- unique) sont conservés et marqués REJETEE avec un motif explicite : seule
-- la plus récente reste PROPOSEE.

-- ── Enums ────────────────────────────────────────────────────────────────
DO $$ BEGIN
    CREATE TYPE "RevisionStatus" AS ENUM ('PROPOSEE', 'VALIDEE', 'REJETEE', 'RENONCEE');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    CREATE TYPE "IndexationRegime" AS ENUM ('LOI_1989', 'ECHELLE_MOBILE', 'REVISION_TRIENNALE', 'CONTRACTUEL');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- ── RentRevision ─────────────────────────────────────────────────────────
ALTER TABLE "RentRevision" ADD COLUMN IF NOT EXISTS "status" "RevisionStatus" NOT NULL DEFAULT 'PROPOSEE';
ALTER TABLE "RentRevision" ADD COLUMN IF NOT EXISTS "scheduledDate" TIMESTAMP(3);
ALTER TABLE "RentRevision" ADD COLUMN IF NOT EXISTS "referenceQuarter" INTEGER;
ALTER TABLE "RentRevision" ADD COLUMN IF NOT EXISTS "referenceYear" INTEGER;
ALTER TABLE "RentRevision" ADD COLUMN IF NOT EXISTS "baseQuarter" INTEGER;
ALTER TABLE "RentRevision" ADD COLUMN IF NOT EXISTS "baseYear" INTEGER;
ALTER TABLE "RentRevision" ADD COLUMN IF NOT EXISTS "source" TEXT;
ALTER TABLE "RentRevision" ADD COLUMN IF NOT EXISTS "createdById" TEXT;
ALTER TABLE "RentRevision" ADD COLUMN IF NOT EXISTS "notifiedAt" TIMESTAMP(3);
ALTER TABLE "RentRevision" ADD COLUMN IF NOT EXISTS "notificationProofId" TEXT;
ALTER TABLE "RentRevision" ADD COLUMN IF NOT EXISTS "rejectedAt" TIMESTAMP(3);
ALTER TABLE "RentRevision" ADD COLUMN IF NOT EXISTS "rejectedById" TEXT;
ALTER TABLE "RentRevision" ADD COLUMN IF NOT EXISTS "rejectionReason" TEXT;

-- Statut depuis le booléen historique (seules les lignes encore au défaut).
UPDATE "RentRevision"
SET "status" = 'VALIDEE'
WHERE "isValidated" = true AND "status" = 'PROPOSEE';

-- Échéance couverte : à défaut de mieux, la date d'effet. Le calendrier
-- tolère les dates d'effet décalées (révision tardive) en retenant la
-- dernière échéance contractuelle antérieure ou égale (+31 j de tolérance).
UPDATE "RentRevision"
SET "scheduledDate" = "effectiveDate"
WHERE "scheduledDate" IS NULL;

-- Trimestre de référence relu depuis la formule : "... [T3 2025] ...".
UPDATE "RentRevision"
SET "referenceQuarter" = (substring("formula" from '\[T([1-4]) [0-9]{4}\]'))::INTEGER,
    "referenceYear"    = (substring("formula" from '\[T[1-4] ([0-9]{4})\]'))::INTEGER
WHERE "referenceQuarter" IS NULL
  AND "formula" ~ '\[T[1-4] [0-9]{4}\]';

-- Trimestre de base : même trimestre que la référence, année retrouvée dans
-- les indices INSEE à partir de la valeur de l'indice de base (la plus récente
-- antérieure à la référence).
UPDATE "RentRevision" r
SET "baseQuarter" = r."referenceQuarter",
    "baseYear" = (
        SELECT MAX(i."year")
        FROM "InseeIndex" i
        WHERE i."indexType" = r."indexType"
          AND i."quarter" = r."referenceQuarter"
          AND i."year" < r."referenceYear"
          AND ABS(i."value" - r."baseIndexValue") < 0.005
    )
WHERE r."baseQuarter" IS NULL
  AND r."referenceQuarter" IS NOT NULL
  AND r."indexType" <> 'POURCENTAGE_FIXE'
  AND EXISTS (
        SELECT 1 FROM "InseeIndex" i
        WHERE i."indexType" = r."indexType"
          AND i."quarter" = r."referenceQuarter"
          AND i."year" < r."referenceYear"
          AND ABS(i."value" - r."baseIndexValue") < 0.005
  );

-- Doublons de propositions en attente : on garde la plus récente.
WITH ranked AS (
    SELECT "id",
           ROW_NUMBER() OVER (PARTITION BY "leaseId" ORDER BY "createdAt" DESC, "id" DESC) AS rn
    FROM "RentRevision"
    WHERE "status" = 'PROPOSEE'
)
UPDATE "RentRevision" r
SET "status" = 'REJETEE',
    "isValidated" = false,
    "rejectedAt" = CURRENT_TIMESTAMP,
    "rejectionReason" = 'Doublon de proposition en attente détecté lors de la migration (révisions v2)'
FROM ranked
WHERE r."id" = ranked."id" AND ranked.rn > 1;

-- Miroir isValidated (sécurité).
UPDATE "RentRevision" SET "isValidated" = ("status" = 'VALIDEE')
WHERE "isValidated" <> ("status" = 'VALIDEE');

CREATE INDEX IF NOT EXISTS "RentRevision_leaseId_status_idx"
    ON "RentRevision"("leaseId", "status");

-- Une seule révision en attente par bail (anti double clic / cron + manuel).
CREATE UNIQUE INDEX IF NOT EXISTS "RentRevision_one_pending_per_lease"
    ON "RentRevision"("leaseId")
    WHERE "status" = 'PROPOSEE';

-- ── Lease ────────────────────────────────────────────────────────────────
ALTER TABLE "Lease" ADD COLUMN IF NOT EXISTS "indexationRegime" "IndexationRegime";
ALTER TABLE "Lease" ADD COLUMN IF NOT EXISTS "initialIndexValue" DOUBLE PRECISION;
ALTER TABLE "Lease" ADD COLUMN IF NOT EXISTS "initialIndexQuarter" TEXT;
ALTER TABLE "Lease" ADD COLUMN IF NOT EXISTS "tenantIsSme" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Lease" ADD COLUMN IF NOT EXISTS "comparisonIndexMode" TEXT;
ALTER TABLE "Lease" ADD COLUMN IF NOT EXISTS "lastRevisionCheckAt" TIMESTAMP(3);
ALTER TABLE "Lease" ADD COLUMN IF NOT EXISTS "lastRevisionCheckError" TEXT;

-- Indice initial figé, bail sans révision validée : indice de base actuel.
UPDATE "Lease" l
SET "initialIndexValue" = l."baseIndexValue",
    "initialIndexQuarter" = l."baseIndexQuarter"
WHERE l."initialIndexValue" IS NULL
  AND l."baseIndexValue" IS NOT NULL
  AND l."indexType" IS NOT NULL
  AND l."indexType" <> 'POURCENTAGE_FIXE'
  AND NOT EXISTS (
        SELECT 1 FROM "RentRevision" r
        WHERE r."leaseId" = l."id" AND r."status" = 'VALIDEE'
  );

-- Bail déjà révisé : base de la plus ancienne révision validée (trimestre
-- renseigné seulement s'il a pu être retrouvé ci-dessus).
UPDATE "Lease" l
SET "initialIndexValue" = first_rev."baseIndexValue",
    "initialIndexQuarter" = CASE
        WHEN first_rev."baseQuarter" IS NOT NULL AND first_rev."baseYear" IS NOT NULL
        THEN 'T' || first_rev."baseQuarter" || ' ' || first_rev."baseYear"
        ELSE NULL
    END
FROM (
    SELECT DISTINCT ON (r."leaseId")
           r."leaseId", r."baseIndexValue", r."baseQuarter", r."baseYear"
    FROM "RentRevision" r
    WHERE r."status" = 'VALIDEE' AND r."indexType" <> 'POURCENTAGE_FIXE'
    ORDER BY r."leaseId", r."effectiveDate" ASC, r."createdAt" ASC
) AS first_rev
WHERE first_rev."leaseId" = l."id"
  AND l."initialIndexValue" IS NULL
  AND l."indexType" IS NOT NULL
  AND l."indexType" <> 'POURCENTAGE_FIXE';

-- ── Lot ──────────────────────────────────────────────────────────────────
ALTER TABLE "Lot" ADD COLUMN IF NOT EXISTS "dpeClass" TEXT;
