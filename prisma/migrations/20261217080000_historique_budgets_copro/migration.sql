-- Historique des décisions sur les budgets de copropriété (décision de
-- l'utilisateur du 17/12/2026). Équivalent idempotent de
-- scripts/20261217_historique_budgets_copro.sql.
--  1. type énuméré "CoproBudgetDecisionType" (CREATE TYPE, aucun ADD VALUE) ;
--  2. table "CoproBudgetDecision", ses index et clés étrangères (nouvelle
--     table : aucune réécriture d'une table existante) ;
--  3. reprise des décisions déjà enregistrées : budget approuvé (date
--     d'approbation, assemblée si elle existe encore), rejeté ou soumis (date
--     de dernière modification) ; marquées "isBackfill". Rejouable : une
--     décision déjà reprise n'est pas recréée.
-- Migration listée dans FAILED_CANDIDATES de scripts/prisma-migrate-safe.sh.
SET lock_timeout = '5s';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_type t
    JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE t.typname = 'CoproBudgetDecisionType' AND n.nspname = current_schema()
  ) THEN
    CREATE TYPE "CoproBudgetDecisionType" AS ENUM ('SUBMITTED', 'APPROVED', 'REJECTED');
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = current_schema() AND table_name = 'CoproBudgetDecision'
  ) THEN
    CREATE TABLE "CoproBudgetDecision" (
      "id" TEXT NOT NULL,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "budgetId" TEXT NOT NULL,
      "decision" "CoproBudgetDecisionType" NOT NULL,
      "decidedAt" TIMESTAMP(3) NOT NULL,
      "assemblyId" TEXT,
      "decidedById" TEXT,
      "isBackfill" BOOLEAN NOT NULL DEFAULT false,
      CONSTRAINT "CoproBudgetDecision_pkey" PRIMARY KEY ("id")
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = current_schema() AND indexname = 'CoproBudgetDecision_budgetId_decidedAt_idx') THEN
    CREATE INDEX "CoproBudgetDecision_budgetId_decidedAt_idx" ON "CoproBudgetDecision" ("budgetId", "decidedAt");
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = current_schema() AND indexname = 'CoproBudgetDecision_assemblyId_idx') THEN
    CREATE INDEX "CoproBudgetDecision_assemblyId_idx" ON "CoproBudgetDecision" ("assemblyId");
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = current_schema() AND indexname = 'CoproBudgetDecision_decidedById_idx') THEN
    CREATE INDEX "CoproBudgetDecision_decidedById_idx" ON "CoproBudgetDecision" ("decidedById");
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'CoproBudgetDecision_budgetId_fkey') THEN
    ALTER TABLE "CoproBudgetDecision" ADD CONSTRAINT "CoproBudgetDecision_budgetId_fkey"
      FOREIGN KEY ("budgetId") REFERENCES "CoproBudget"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'CoproBudgetDecision_assemblyId_fkey') THEN
    ALTER TABLE "CoproBudgetDecision" ADD CONSTRAINT "CoproBudgetDecision_assemblyId_fkey"
      FOREIGN KEY ("assemblyId") REFERENCES "CoproAssembly"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'CoproBudgetDecision_decidedById_fkey') THEN
    ALTER TABLE "CoproBudgetDecision" ADD CONSTRAINT "CoproBudgetDecision_decidedById_fkey"
      FOREIGN KEY ("decidedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- Reprise des décisions existantes (une par budget au statut SUBMITTED,
-- APPROVED ou REJECTED, si aucune décision de ce type n'existe encore).
DO $$
BEGIN
  INSERT INTO "CoproBudgetDecision" ("id", "budgetId", "decision", "decidedAt", "assemblyId", "isBackfill")
  SELECT
    CONCAT('cbdh', substr(md5(random()::text || clock_timestamp()::text || b."id"), 1, 21)),
    b."id",
    b."status"::text::"CoproBudgetDecisionType",
    CASE WHEN b."status" = 'APPROVED' THEN COALESCE(b."approvedAt", b."updatedAt") ELSE b."updatedAt" END,
    CASE WHEN b."status" = 'APPROVED' THEN a."id" ELSE NULL END,
    true
  FROM "CoproBudget" b
  LEFT JOIN "CoproAssembly" a ON a."id" = b."approvedByAssemblyId"
  WHERE b."status" IN ('SUBMITTED', 'APPROVED', 'REJECTED')
    AND NOT EXISTS (
      SELECT 1 FROM "CoproBudgetDecision" d
      WHERE d."budgetId" = b."id" AND d."decision"::text = b."status"::text
    );
END $$;

RESET lock_timeout;
