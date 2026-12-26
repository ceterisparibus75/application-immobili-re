-- Additif, les transferts existants restent des envois.
ALTER TABLE "Transfer"
  ADD COLUMN IF NOT EXISTS "collection" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "presentation" JSONB;
ALTER TABLE "TransferFile"
  ADD COLUMN IF NOT EXISTS "directory" TEXT,
  ADD COLUMN IF NOT EXISTS "importedDocumentId" TEXT;
