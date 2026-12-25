SET lock_timeout = '5s';
CREATE TABLE IF NOT EXISTS public."TreasuryForecast" (
  "societyId" TEXT NOT NULL REFERENCES public."Society"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "day" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "data" JSONB NOT NULL,
  PRIMARY KEY ("societyId", "day")
);
ALTER TABLE public."TreasuryForecast" ENABLE ROW LEVEL SECURITY;
RESET lock_timeout;
