CREATE TABLE IF NOT EXISTS "ChargeYearReview" (
  "leaseId" TEXT NOT NULL REFERENCES "Lease"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "fiscalYear" INTEGER NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'CHECK',
  "calledCents" INTEGER,
  "adjustmentCents" INTEGER,
  "payment" TEXT NOT NULL DEFAULT 'UNKNOWN',
  "reference" TEXT NOT NULL DEFAULT '',
  "note" TEXT NOT NULL DEFAULT '',
  "version" INTEGER NOT NULL DEFAULT 1,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ChargeYearReview_pkey" PRIMARY KEY ("leaseId","fiscalYear")
);
ALTER TABLE "ChargeYearReview" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "ChargeYearReview" FROM PUBLIC;
DO $$ BEGIN
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='anon') THEN REVOKE ALL ON "ChargeYearReview" FROM anon; END IF;
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='authenticated') THEN REVOKE ALL ON "ChargeYearReview" FROM authenticated; END IF;
END $$;
