SET lock_timeout = '5s';
DO $$
BEGIN
  IF to_regclass('public."TreasuryPlan"') IS NULL THEN
    EXECUTE 'CREATE TABLE public."TreasuryPlan" (
      "societyId" TEXT PRIMARY KEY REFERENCES public."Society"("id") ON DELETE CASCADE ON UPDATE CASCADE,
      "version" INTEGER NOT NULL DEFAULT 1,
      "settings" JSONB NOT NULL,
      "updatedAt" TIMESTAMP(3) NOT NULL
    )';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_class WHERE oid = to_regclass('public."TreasuryPlan"') AND relrowsecurity) THEN
    EXECUTE 'ALTER TABLE public."TreasuryPlan" ENABLE ROW LEVEL SECURITY';
  END IF;
END $$;
RESET lock_timeout;
