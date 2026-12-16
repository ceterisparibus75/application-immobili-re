-- AlterEnum: add AVENANT_LOT value
-- (16/12/2026, audit A292 : marqueur d'ordre des octets UTF-8 (BOM) retiré en tête
-- de fichier — PostgreSQL refusait la migration sur une base vierge, erreur 42601 —
-- et instructions rendues idempotentes. `prisma migrate deploy` ne compare pas les
-- sommes de contrôle des migrations déjà appliquées : sans effet sur la production.)
ALTER TYPE "AmendmentType" ADD VALUE IF NOT EXISTS 'AVENANT_LOT';

-- AlterTable: add documentId column to LeaseAmendment
ALTER TABLE "LeaseAmendment" ADD COLUMN IF NOT EXISTS "documentId" TEXT;

-- CreateIndex
CREATE INDEX IF NOT EXISTS "LeaseAmendment_documentId_idx" ON "LeaseAmendment"("documentId");

-- AddForeignKey
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'LeaseAmendment_documentId_fkey' AND conrelid = '"LeaseAmendment"'::regclass) THEN
    ALTER TABLE "LeaseAmendment" ADD CONSTRAINT "LeaseAmendment_documentId_fkey"
      FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
