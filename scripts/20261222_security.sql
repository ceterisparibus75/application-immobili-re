SET lock_timeout = '5s';
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "sessionVersion" INTEGER NOT NULL DEFAULT 0;
CREATE OR REPLACE FUNCTION public.revoke_password_sessions() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
 IF NEW."passwordHash" IS DISTINCT FROM OLD."passwordHash" THEN
   NEW."sessionVersion" := OLD."sessionVersion" + 1;
 END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER revoke_password_sessions BEFORE UPDATE OF "passwordHash" ON public."User"
FOR EACH ROW EXECUTE FUNCTION public.revoke_password_sessions();
ALTER TABLE "Society" ADD COLUMN IF NOT EXISTS "stripePendingId" TEXT,
 ADD COLUMN IF NOT EXISTS "stripePendingAt" TIMESTAMP(3),
 ADD COLUMN IF NOT EXISTS "stripePendingActor" TEXT,
 ADD COLUMN IF NOT EXISTS "stripePendingRequest" TEXT;
RESET lock_timeout;
SET lock_timeout = '5s';
ALTER TABLE "SupplierInboxConfig" ALTER COLUMN "webhookSecretHash" SET DEFAULT '',
 ADD COLUMN IF NOT EXISTS "trustedSenders" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "SupplierInboundAttachment" ADD COLUMN IF NOT EXISTS "senderReviewRequired" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "GdprRequest" ADD COLUMN IF NOT EXISTS "identityVerifiedAt" TIMESTAMP(3),
 ADD COLUMN IF NOT EXISTS "identityVerifiedBy" TEXT;
RESET lock_timeout;

CREATE TABLE IF NOT EXISTS "StripeFollowUp" (
  id TEXT PRIMARY KEY, "societyId" TEXT UNIQUE NOT NULL, actor TEXT NOT NULL,
  "disconnectId" TEXT, connected BOOLEAN NOT NULL, "retryAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
ALTER TABLE "StripeFollowUp" ENABLE ROW LEVEL SECURITY;
