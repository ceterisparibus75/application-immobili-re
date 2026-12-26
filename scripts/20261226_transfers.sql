SET lock_timeout = '5s';
DO $room$
BEGIN
CREATE TABLE IF NOT EXISTS "Transfer" (
    "nextPurgeAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sweptAt" TIMESTAMP(3),
    "id" TEXT NOT NULL,
    "societyId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "senderEmail" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "message" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "dataroomId" TEXT,
    "buildingId" TEXT,
    "unitId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "purgedAt" TIMESTAMP(3),

    CONSTRAINT "Transfer_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "TransferFile" (
    "id" TEXT NOT NULL,
    "transferId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "size" BIGINT NOT NULL,
    "mime" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "documentId" TEXT,
    "sourceRevision" TEXT,
    "storageRevision" TEXT,
    "digest" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "nextScanAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TransferFile_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "TransferRecipient" (
    "id" TEXT NOT NULL,
    "transferId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "invitationId" TEXT,
    "tokenHash" TEXT NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "codeHash" TEXT,
    "codeExpiresAt" TIMESTAMP(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastCodeAt" TIMESTAMP(3),
    "downloads" INTEGER NOT NULL DEFAULT 0,
    "lastDownloadAt" TIMESTAMP(3),

    CONSTRAINT "TransferRecipient_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "Transfer_societyId_createdAt_idx" ON "Transfer"("societyId", "createdAt");

CREATE INDEX IF NOT EXISTS "Transfer_purgedAt_expiresAt_idx" ON "Transfer"("purgedAt", "expiresAt");

CREATE INDEX IF NOT EXISTS "TransferFile_transferId_idx" ON "TransferFile"("transferId");

CREATE INDEX IF NOT EXISTS "TransferFile_status_nextScanAt_idx" ON "TransferFile"("status", "nextScanAt");

CREATE UNIQUE INDEX IF NOT EXISTS "TransferRecipient_tokenHash_key" ON "TransferRecipient"("tokenHash");

CREATE UNIQUE INDEX IF NOT EXISTS "TransferRecipient_transferId_email_key" ON "TransferRecipient"("transferId", "email");

IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public."Transfer"'::regclass AND conname='Transfer_societyId_fkey') THEN
    ALTER TABLE "Transfer" ADD CONSTRAINT "Transfer_societyId_fkey" FOREIGN KEY ("societyId") REFERENCES "Society"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;

IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public."TransferFile"'::regclass AND conname='TransferFile_transferId_fkey') THEN
    ALTER TABLE "TransferFile" ADD CONSTRAINT "TransferFile_transferId_fkey" FOREIGN KEY ("transferId") REFERENCES "Transfer"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public."TransferRecipient"'::regclass AND conname='TransferRecipient_transferId_fkey') THEN
    ALTER TABLE "TransferRecipient" ADD CONSTRAINT "TransferRecipient_transferId_fkey" FOREIGN KEY ("transferId") REFERENCES "Transfer"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
ALTER TABLE public."Transfer" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."TransferFile" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."TransferRecipient" ENABLE ROW LEVEL SECURITY;
END $room$;
