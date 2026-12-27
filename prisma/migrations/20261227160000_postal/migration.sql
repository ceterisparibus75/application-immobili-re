SET lock_timeout = '5s';
DO $postal$
BEGIN
IF to_regclass('public."PostalLetter"') IS NULL THEN
CREATE TABLE "PostalLetter" (
 "id" TEXT PRIMARY KEY, "societyId" TEXT NOT NULL REFERENCES "Society"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 "source" TEXT NOT NULL, "tenantId" TEXT NOT NULL, "recipient" TEXT NOT NULL,
 "mode" TEXT NOT NULL, "environment" TEXT NOT NULL, "pdf" BYTEA NOT NULL,
 "documentId" TEXT, "filingProof" BYTEA, "deliveryProof" BYTEA, "returnProof" BYTEA,
 "nextCheck" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
 "actorId" TEXT NOT NULL, "addresses" JSONB NOT NULL, "state" TEXT NOT NULL DEFAULT 'PENDING',
 "sessionId" TEXT UNIQUE, "providerId" TEXT, "quotedCents" INTEGER NOT NULL, "providerTotal" DECIMAL(12,6),
 "priceCents" INTEGER, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
END IF;
IF to_regclass('public."PostalLetter_societyId_createdAt_id_idx"') IS NULL THEN
CREATE INDEX "PostalLetter_societyId_createdAt_id_idx" ON "PostalLetter"("societyId","createdAt","id");
END IF;
IF to_regclass('public."PostalLetter_state_nextCheck_idx"') IS NULL THEN
CREATE INDEX "PostalLetter_state_nextCheck_idx" ON "PostalLetter"("state","nextCheck");
END IF;
IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public."PostalLetter"'::regclass) THEN
ALTER TABLE "PostalLetter" ENABLE ROW LEVEL SECURITY;
END IF;
REVOKE ALL ON "PostalLetter" FROM PUBLIC;

 IF EXISTS (SELECT FROM pg_roles WHERE rolname='anon') THEN REVOKE ALL ON "PostalLetter" FROM anon; END IF;
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='authenticated') THEN REVOKE ALL ON "PostalLetter" FROM authenticated; END IF;
END $postal$;
RESET lock_timeout;
