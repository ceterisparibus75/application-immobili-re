import { createHash, randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { prisma } from "@/lib/prisma";

type Subject = { id: string; societyId: string; issueDate: Date; invoiceType: string;
  tenantId: string; leaseId: string | null; fileUrl: string | null };

export async function archivePdf(storage: SupabaseClient | null, bucket: string, invoice: Subject,
  bytes: Buffer, name: string, purpose: "generation" | "envoi") {
  if (!storage) throw new Error("Archivage indisponible");
  const { id, societyId, tenantId, leaseId } = invoice;
  const receipt = invoice.invoiceType === "QUITTANCE";
  const path = `${receipt ? "quittances" : "invoices"}/${societyId}/${invoice.issueDate.getFullYear()}/${randomUUID()}.pdf`;
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const { error } = await storage.storage.from(bucket).upload(path, bytes,
    { contentType: "application/pdf", upsert: false });
  if (error) throw new Error("Échec du dépôt PDF");
  await prisma.$transaction(async tx => {
    await tx.auditLog.create({ data: { societyId, action: "GENERATE_PDF", entity: "Invoice", entityId: id,
      details: { format: "pdf-version", purpose, storagePath: path, sha256, previous: invoice.fileUrl?.startsWith("http") ? null : invoice.fileUrl } } });
    // La première génération ne doit jamais déclasser une version envoyée.
    if (purpose === "generation" || receipt && !invoice.fileUrl) {
      const first = await tx.invoice.updateMany({ where: { id, societyId, fileUrl: null }, data: { fileUrl: path } });
      if (first.count && receipt) await tx.document.create({ data: {
        societyId, tenantId, ...(leaseId ? {leaseId} : {}), storagePath: path, fileUrl: path, fileName: name,
        category: "quittance", mimeType: "application/pdf", fileSize: bytes.length,
      } });
    }
  });
  return { path, sha256 };
}
