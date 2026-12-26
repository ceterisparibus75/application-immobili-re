SET lock_timeout = '5s';
DO $room$
BEGIN
ALTER TABLE "Dataroom" ADD COLUMN IF NOT EXISTS "ndaDocuSign" JSONB,
ADD COLUMN IF NOT EXISTS "visionRules" JSONB,
ADD COLUMN IF NOT EXISTS "workspace" JSONB;

ALTER TABLE "DataroomDocument" ADD COLUMN IF NOT EXISTS "vision" JSONB;

CREATE TABLE IF NOT EXISTS "DataroomInvestment" (
    "dataroomId" TEXT NOT NULL,
    "buildingIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "syncMode" TEXT NOT NULL DEFAULT 'ASSISTED',
    "audience" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "deadline" TIMESTAMP(3),
    "offerType" TEXT NOT NULL DEFAULT 'CLOSED',
    "draft" JSONB,
    "published" JSONB,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DataroomInvestment_pkey" PRIMARY KEY ("dataroomId")
);

CREATE TABLE IF NOT EXISTS "DataroomBid" (
    "id" TEXT NOT NULL,
    "invitationId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "amount" DECIMAL(14,2) NOT NULL,
    "terms" JSONB NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'RECEIVED',

    CONSTRAINT "DataroomBid_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "DataroomPersonal" (
    "id" TEXT NOT NULL,
    "dataroomId" TEXT NOT NULL,
    "invitationId" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "favorite" BOOLEAN NOT NULL DEFAULT false,
    "reviewed" BOOLEAN NOT NULL DEFAULT false,
    "seconds" INTEGER NOT NULL DEFAULT 0,
    "lastActive" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DataroomPersonal_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "DataroomAgreementTemplate" (
    "id" TEXT NOT NULL,
    "societyId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "title" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "pdf" BYTEA,
    "fingerprint" TEXT NOT NULL,

    CONSTRAINT "DataroomAgreementTemplate_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "DataroomEnvelope" (
    "id" TEXT NOT NULL,
    "societyId" TEXT NOT NULL,
    "dataroomId" TEXT NOT NULL,
    "invitationId" TEXT NOT NULL,
    "revision" TEXT NOT NULL,
    "signer" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "circuit" JSONB NOT NULL,
    "title" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "envelopeId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'CREATING',
    "completedAt" TIMESTAMP(3),
    "original" BYTEA NOT NULL,
    "originalHash" TEXT NOT NULL,
    "signed" BYTEA,
    "signedHash" TEXT,
    "certificate" BYTEA,
    "certificateHash" TEXT,
    "history" JSONB NOT NULL DEFAULT '[]',

    CONSTRAINT "DataroomEnvelope_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "DataroomBid_invitationId_createdAt_idx" ON "DataroomBid"("invitationId", "createdAt");

CREATE UNIQUE INDEX IF NOT EXISTS "DataroomBid_invitationId_requestId_key" ON "DataroomBid"("invitationId", "requestId");

CREATE INDEX IF NOT EXISTS "DataroomPersonal_dataroomId_idx" ON "DataroomPersonal"("dataroomId");

CREATE UNIQUE INDEX IF NOT EXISTS "DataroomPersonal_invitationId_documentId_key" ON "DataroomPersonal"("invitationId", "documentId");

CREATE INDEX IF NOT EXISTS "DataroomAgreementTemplate_societyId_createdAt_idx" ON "DataroomAgreementTemplate"("societyId", "createdAt");

CREATE UNIQUE INDEX IF NOT EXISTS "DataroomEnvelope_envelopeId_key" ON "DataroomEnvelope"("envelopeId");

CREATE INDEX IF NOT EXISTS "DataroomEnvelope_societyId_createdAt_idx" ON "DataroomEnvelope"("societyId", "createdAt");

CREATE INDEX IF NOT EXISTS "DataroomEnvelope_dataroomId_createdAt_idx" ON "DataroomEnvelope"("dataroomId", "createdAt");

CREATE INDEX IF NOT EXISTS "DataroomEnvelope_status_createdAt_idx" ON "DataroomEnvelope"("status", "createdAt");

CREATE UNIQUE INDEX IF NOT EXISTS "DataroomEnvelope_invitationId_revision_key" ON "DataroomEnvelope"("invitationId", "revision");

IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public."DataroomInvestment"'::regclass AND conname='DataroomInvestment_dataroomId_fkey') THEN
    ALTER TABLE "DataroomInvestment" ADD CONSTRAINT "DataroomInvestment_dataroomId_fkey" FOREIGN KEY ("dataroomId") REFERENCES "Dataroom"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public."DataroomBid"'::regclass AND conname='DataroomBid_invitationId_fkey') THEN
    ALTER TABLE "DataroomBid" ADD CONSTRAINT "DataroomBid_invitationId_fkey" FOREIGN KEY ("invitationId") REFERENCES "DataroomInvitation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public."DataroomPersonal"'::regclass AND conname='DataroomPersonal_dataroomId_fkey') THEN
    ALTER TABLE "DataroomPersonal" ADD CONSTRAINT "DataroomPersonal_dataroomId_fkey" FOREIGN KEY ("dataroomId") REFERENCES "Dataroom"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public."DataroomPersonal"'::regclass AND conname='DataroomPersonal_invitationId_fkey') THEN
    ALTER TABLE "DataroomPersonal" ADD CONSTRAINT "DataroomPersonal_invitationId_fkey" FOREIGN KEY ("invitationId") REFERENCES "DataroomInvitation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
ALTER TABLE public."DataroomInvestment" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."DataroomBid" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."DataroomPersonal" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."DataroomAgreementTemplate" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."DataroomEnvelope" ENABLE ROW LEVEL SECURITY;
END $room$;
