SET lock_timeout = '5s';
ALTER TABLE public."TreasuryArbitrage" ADD COLUMN IF NOT EXISTS "terms" JSONB;
ALTER TABLE public."TreasuryArbitrage" ADD COLUMN IF NOT EXISTS "repaymentLinks" JSONB;
RESET lock_timeout;
