SET lock_timeout = '5s';
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid = '"Charge"'::regclass AND attname = 'mergedChargeIds' AND NOT attisdropped) THEN
    EXECUTE 'ALTER TABLE "Charge" ADD COLUMN "mergedChargeIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[]';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid = '"Charge"'::regclass AND attname = 'extraInvoiceUrls' AND NOT attisdropped) THEN
    EXECUTE 'ALTER TABLE "Charge" ADD COLUMN "extraInvoiceUrls" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[]';
  END IF;
END $$;
RESET lock_timeout;
