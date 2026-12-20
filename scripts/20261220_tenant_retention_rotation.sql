SET lock_timeout = '5s';
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid = 'public."Tenant"'::regclass
      AND attname = 'retentionAttemptAt' AND NOT attisdropped
  ) THEN
    ALTER TABLE public."Tenant" ADD COLUMN "retentionAttemptAt" TIMESTAMP(3);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'Tenant'
      AND column_name = 'retentionAttemptAt' AND data_type = 'timestamp without time zone'
      AND datetime_precision = 3 AND is_nullable = 'YES'
  ) THEN
    RAISE EXCEPTION 'Tenant.retentionAttemptAt incompatible';
  END IF;
END $$;
RESET lock_timeout;
SELECT table_name, column_name, data_type, datetime_precision, is_nullable
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'Tenant' AND column_name = 'retentionAttemptAt';
