SET lock_timeout = '5s';
DO $signature_workspace$
BEGIN
  CREATE TABLE IF NOT EXISTS public."SignatureWorkspace" (
    "societyId" TEXT PRIMARY KEY REFERENCES public."Society"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "monthlyQuota" INTEGER,
    "unitCents" INTEGER,
    "monthlyBudgetCents" INTEGER,
    "provider" TEXT,
    "accountLabel" TEXT,
    "linkedAt" TIMESTAMP(3),
    "linkedBy" TEXT,
    "credentials" TEXT,
    "oauthStateHash" TEXT,
    "oauthUserId" TEXT,
    "oauthExpiresAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL
  );
  ALTER TABLE public."SignatureWorkspace" ENABLE ROW LEVEL SECURITY;
END $signature_workspace$;
