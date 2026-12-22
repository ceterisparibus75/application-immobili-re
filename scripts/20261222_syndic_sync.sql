CREATE TABLE IF NOT EXISTS "SyndicSource" (
 "buildingId" TEXT PRIMARY KEY REFERENCES "Building"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 "societyId" TEXT NOT NULL, "account" TEXT NOT NULL, "company" INTEGER NOT NULL, "label" TEXT NOT NULL,
 "tag" TEXT NOT NULL, "secret" TEXT NOT NULL, "revision" TEXT NOT NULL,
 "resume" TEXT NOT NULL DEFAULT '', "page" INTEGER NOT NULL DEFAULT 1, "position" INTEGER NOT NULL DEFAULT 0,
 "nextAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "checkedAt" TIMESTAMP(3), "message" TEXT NOT NULL DEFAULT '',
 UNIQUE ("account","company","tag")
);
CREATE INDEX IF NOT EXISTS "SyndicSource_nextAt_idx" ON "SyndicSource"("nextAt");
CREATE TABLE IF NOT EXISTS "SyndicEvidence" (
 "documentId" TEXT PRIMARY KEY REFERENCES "Document"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 "societyId" TEXT NOT NULL, "buildingId" TEXT NOT NULL, "digest" TEXT NOT NULL, "remote" TEXT NOT NULL,
 "fiscalYear" INTEGER, "kind" TEXT NOT NULL, "version" INTEGER NOT NULL DEFAULT 1,
 UNIQUE ("buildingId","digest")
);
CREATE INDEX IF NOT EXISTS "SyndicEvidence_societyId_buildingId_fiscalYear_idx" ON "SyndicEvidence"("societyId","buildingId","fiscalYear");
ALTER TABLE "SyndicSource" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SyndicEvidence" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "SyndicSource","SyndicEvidence" FROM PUBLIC;
DO $$ BEGIN
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='anon') THEN REVOKE ALL ON "SyndicSource","SyndicEvidence" FROM anon; END IF;
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='authenticated') THEN REVOKE ALL ON "SyndicSource","SyndicEvidence" FROM authenticated; END IF;
END $$;
