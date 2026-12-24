SET lock_timeout = '5s';
CREATE TABLE IF NOT EXISTS public."TreasuryArbitrage" (
  "id" TEXT PRIMARY KEY,
  "sourceId" TEXT NOT NULL REFERENCES public."Society"("id") ON DELETE CASCADE,
  "targetId" TEXT NOT NULL REFERENCES public."Society"("id") ON DELETE CASCADE,
  "amount" BIGINT NOT NULL CHECK ("amount" > 0),
  "convention" TEXT NOT NULL,
  "scenario" TEXT NOT NULL,
  "due" TEXT NOT NULL,
  "state" TEXT NOT NULL DEFAULT 'PROPOSED',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "decidedAt" TIMESTAMP(3),
  "decidedBy" TEXT,
  "sourceAccount" TEXT,
  "targetAccount" TEXT,
  "debit" TEXT UNIQUE,
  "credit" TEXT UNIQUE,
  "checkedAt" TIMESTAMP(3),
  "completedAt" TIMESTAMP(3),
  CHECK ("sourceId" <> "targetId"),
  CHECK ("state" <> 'DONE' OR ("debit" IS NOT NULL AND "credit" IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS "TreasuryArbitrage_pending" ON public."TreasuryArbitrage" ("sourceId","targetId") WHERE "state"='PROPOSED';
CREATE UNIQUE INDEX IF NOT EXISTS "TreasuryArbitrage_active" ON public."TreasuryArbitrage" ("targetId") WHERE "state" IN ('APPROVED','PARTIAL','REVIEW');
ALTER TABLE public."TreasuryArbitrage" ENABLE ROW LEVEL SECURITY;
RESET lock_timeout;
