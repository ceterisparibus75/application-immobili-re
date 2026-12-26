SET lock_timeout = '5s';
DO $health$
BEGIN
  CREATE TABLE IF NOT EXISTS public."DataroomHealth" (
    "id" TEXT PRIMARY KEY,
    "checkedAt" TIMESTAMP(3) NOT NULL,
    "healthy" BOOLEAN NOT NULL,
    "failureAt" TIMESTAMP(3),
    "reason" TEXT
  );
  ALTER TABLE public."DataroomHealth" ENABLE ROW LEVEL SECURITY;
  ALTER TABLE public."DataroomEnvelope"
    ADD COLUMN IF NOT EXISTS "integrityCheckedAt" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "integrityValid" BOOLEAN;
  CREATE INDEX IF NOT EXISTS "DataroomEnvelope_integrity_idx"
    ON public."DataroomEnvelope" ("status", "integrityCheckedAt", "id");
END $health$;
