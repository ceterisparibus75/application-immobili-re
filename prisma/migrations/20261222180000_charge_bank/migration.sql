SET LOCAL lock_timeout='5s';
ALTER TABLE "Charge" ADD COLUMN IF NOT EXISTS "bankTransactionId" TEXT;
DO $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='"Charge"'::regclass AND conname='Charge_bankTransactionId_fkey') THEN
   ALTER TABLE "Charge" ADD CONSTRAINT "Charge_bankTransactionId_fkey" FOREIGN KEY ("bankTransactionId") REFERENCES "BankTransaction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
 END IF;
END $$;
CREATE INDEX IF NOT EXISTS "Charge_bankTransactionId_idx" ON "Charge"("bankTransactionId");
