SET lock_timeout = '5s';
DO $reservation$
BEGIN
 IF to_regclass('public."DepositReservation"') IS NULL THEN
  EXECUTE $ddl$CREATE TABLE public."DepositReservation" (
    "invoiceId" TEXT PRIMARY KEY,
    "societyId" TEXT NOT NULL,
    "invoiceNumber" TEXT NOT NULL CHECK (btrim("invoiceNumber") <> ''),
    "state" TEXT NOT NULL,
    "channel" TEXT,
    "attempt" INTEGER NOT NULL DEFAULT 0,
    CHECK (("state" = 'READY' AND "attempt" = 0 AND "channel" IS NULL)
        OR ("state" IN ('PENDING','REJECTED','SENT') AND "attempt" > 0
            AND "channel" IS NOT NULL AND "channel" IN ('PA','CHORUS')))
  )$ddl$;
 END IF;
 IF to_regclass('public."DepositReservation_societyId_invoiceNumber_key"') IS NULL THEN
  EXECUTE 'CREATE UNIQUE INDEX "DepositReservation_societyId_invoiceNumber_key" ON public."DepositReservation" ("societyId","invoiceNumber")';
 END IF;
 IF NOT EXISTS (SELECT FROM pg_class WHERE oid='public."DepositReservation"'::regclass AND relrowsecurity) THEN
  EXECUTE 'ALTER TABLE public."DepositReservation" ENABLE ROW LEVEL SECURITY';
 END IF;
END $reservation$;
RESET lock_timeout;
