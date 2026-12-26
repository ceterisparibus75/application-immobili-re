SET lock_timeout = '5s';
DO $room$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='public."Dataroom"'::regclass AND attname='invitationsOnly' AND NOT attisdropped) THEN
    EXECUTE $sql$ALTER TABLE "Dataroom" ADD COLUMN IF NOT EXISTS "invitationsOnly" BOOLEAN NOT NULL DEFAULT false$sql$;
  END IF;
  IF to_regclass('public."DataroomInvitation"') IS NULL THEN
    EXECUTE $sql$CREATE TABLE IF NOT EXISTS "DataroomInvitation" (
  id TEXT PRIMARY KEY, "dataroomId" TEXT NOT NULL REFERENCES "Dataroom"(id) ON DELETE CASCADE ON UPDATE CASCADE,
  email TEXT NOT NULL, "groupId" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt" TIMESTAMP(3) NOT NULL, "revokedAt" TIMESTAMP(3), "openedAt" TIMESTAMP(3), "acceptedAt" TIMESTAMP(3),
  reminders BOOLEAN NOT NULL DEFAULT false, "reminderCount" INTEGER NOT NULL DEFAULT 0, delivery TEXT NOT NULL DEFAULT 'PENDING'
)$sql$;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_class WHERE oid='public."DataroomInvitation"'::regclass AND NOT relrowsecurity) THEN
    EXECUTE 'ALTER TABLE public."DataroomInvitation" ENABLE ROW LEVEL SECURITY';
  END IF;
  IF to_regclass('public."DataroomInvitation_dataroomId_idx"') IS NULL THEN
    EXECUTE $sql$CREATE INDEX IF NOT EXISTS "DataroomInvitation_dataroomId_idx" ON "DataroomInvitation"("dataroomId")$sql$;
  END IF;
  IF to_regclass('public."DataroomInvitation_reminders_createdAt_idx"') IS NULL THEN
    EXECUTE $sql$CREATE INDEX IF NOT EXISTS "DataroomInvitation_reminders_createdAt_idx" ON "DataroomInvitation"(reminders,"createdAt")$sql$;
  END IF;
  IF to_regclass('public."DataroomEvent"') IS NULL THEN
    EXECUTE $sql$CREATE TABLE IF NOT EXISTS "DataroomEvent" (
  id TEXT PRIMARY KEY, "invitationId" TEXT NOT NULL REFERENCES "DataroomInvitation"(id) ON DELETE CASCADE ON UPDATE CASCADE,
  "documentId" TEXT NOT NULL, kind TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
)$sql$;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_class WHERE oid='public."DataroomEvent"'::regclass AND NOT relrowsecurity) THEN
    EXECUTE 'ALTER TABLE public."DataroomEvent" ENABLE ROW LEVEL SECURITY';
  END IF;
  IF to_regclass('public."DataroomEvent_invitationId_documentId_idx"') IS NULL THEN
    EXECUTE $sql$CREATE INDEX IF NOT EXISTS "DataroomEvent_invitationId_documentId_idx" ON "DataroomEvent"("invitationId","documentId")$sql$;
  END IF;
  IF to_regclass('public."DataroomSignature"') IS NULL THEN
    EXECUTE $sql$CREATE TABLE IF NOT EXISTS "DataroomSignature" (
  id TEXT PRIMARY KEY, "dataroomId" TEXT NOT NULL REFERENCES "Dataroom"(id) ON DELETE CASCADE ON UPDATE CASCADE,
  "invitationId" TEXT, email TEXT NOT NULL, signer TEXT NOT NULL, agreement TEXT NOT NULL,
  "signedAt" TIMESTAMP(3) NOT NULL, "challengeHash" TEXT NOT NULL, seal TEXT NOT NULL
)$sql$;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_class WHERE oid='public."DataroomSignature"'::regclass AND NOT relrowsecurity) THEN
    EXECUTE 'ALTER TABLE public."DataroomSignature" ENABLE ROW LEVEL SECURITY';
  END IF;
  IF to_regclass('public."DataroomSignature_challengeHash_key"') IS NULL THEN
    EXECUTE $sql$CREATE UNIQUE INDEX IF NOT EXISTS "DataroomSignature_challengeHash_key" ON "DataroomSignature"("challengeHash")$sql$;
  END IF;
  IF to_regclass('public."DataroomSignature_dataroomId_signedAt_idx"') IS NULL THEN
    EXECUTE $sql$CREATE INDEX IF NOT EXISTS "DataroomSignature_dataroomId_signedAt_idx" ON "DataroomSignature"("dataroomId","signedAt")$sql$;
  END IF;
END $room$;
