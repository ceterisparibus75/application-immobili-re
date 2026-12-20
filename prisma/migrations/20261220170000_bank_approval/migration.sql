SET lock_timeout = '5s';
ALTER TABLE "Society" ADD COLUMN IF NOT EXISTS "pendingBankRequestId" TEXT;
ALTER TABLE "Society" ADD COLUMN IF NOT EXISTS "pendingBankApprovedBy" TEXT;
ALTER TABLE "Society" ADD COLUMN IF NOT EXISTS "pendingBankApprovalSociety" TEXT;
ALTER TABLE "Proprietaire" ADD COLUMN IF NOT EXISTS "pendingBankRequestId" TEXT;
ALTER TABLE "Proprietaire" ADD COLUMN IF NOT EXISTS "pendingBankApprovedBy" TEXT;
ALTER TABLE "Proprietaire" ADD COLUMN IF NOT EXISTS "pendingBankApprovalSociety" TEXT;
CREATE TABLE IF NOT EXISTS "BankJobStatus" (
 "id" TEXT NOT NULL PRIMARY KEY, "checkedAt" TIMESTAMP(3) NOT NULL, "healthy" BOOLEAN NOT NULL
);
ALTER TABLE "BankJobStatus" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SupplierInvoice" ADD COLUMN IF NOT EXISTS "pendingIbanEncrypted" TEXT;
ALTER TABLE "SupplierInvoice" ADD COLUMN IF NOT EXISTS "pendingBankRequestId" TEXT;
ALTER TABLE "SupplierInvoice" ADD COLUMN IF NOT EXISTS "pendingBankEffectiveAt" TIMESTAMP(3);
ALTER TABLE "SupplierInvoice" ADD COLUMN IF NOT EXISTS "pendingBankRequestedBy" TEXT;
ALTER TABLE "SupplierInvoice" ADD COLUMN IF NOT EXISTS "pendingBankAlertSentAt" TIMESTAMP(3);
ALTER TABLE "SupplierInvoice" ADD COLUMN IF NOT EXISTS "supplierIbanSetBy" TEXT;
RESET lock_timeout;
