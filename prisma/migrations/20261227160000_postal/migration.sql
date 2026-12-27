SET lock_timeout = '5s';
CREATE TABLE IF NOT EXISTS "PostalLetter" (
 "id" TEXT PRIMARY KEY, "societyId" TEXT NOT NULL REFERENCES "Society"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 "source" TEXT NOT NULL, "tenantId" TEXT NOT NULL, "recipient" TEXT NOT NULL,
 "mode" TEXT NOT NULL, "environment" TEXT NOT NULL, "pdf" BYTEA NOT NULL,
 "documentId" TEXT, "filingProof" BYTEA, "deliveryProof" BYTEA, "returnProof" BYTEA,
 "nextCheck" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
 "actorId" TEXT NOT NULL, "addresses" JSONB NOT NULL, "state" TEXT NOT NULL DEFAULT 'PENDING',
 "sessionId" TEXT UNIQUE, "providerId" TEXT, "quotedCents" INTEGER NOT NULL, "providerTotal" DECIMAL(12,6),
 "priceCents" INTEGER, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "PostalLetter_societyId_createdAt_id_idx" ON "PostalLetter"("societyId","createdAt","id");
CREATE INDEX IF NOT EXISTS "PostalLetter_state_nextCheck_idx" ON "PostalLetter"("state","nextCheck");
ALTER TABLE "PostalLetter" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "PostalLetter" FROM PUBLIC;
DO $$ BEGIN
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='anon') THEN REVOKE ALL ON "PostalLetter" FROM anon; END IF;
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='authenticated') THEN REVOKE ALL ON "PostalLetter" FROM authenticated; END IF;
END $$;
RESET lock_timeout;
