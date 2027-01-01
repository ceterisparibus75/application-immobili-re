import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { InvoiceType, Prisma } from "@/generated/prisma/client";
import type { SupabaseClient } from "@supabase/supabase-js";
import { withPdfWriter } from "./pdf-evidence-db";

type Subject = { id: string; societyId: string; issueDate: Date; invoiceType: InvoiceType;
  tenantId: string; leaseId: string | null; fileUrl: string | null; updatedAt: Date };

const depositProof=z.object({
  purpose:z.enum(["generation","envoi"]),storagePath:z.string().min(1),bucket:z.string().min(1),
  sha256:z.string().regex(/^[a-f0-9]{64}$/),tenantId:z.string().min(1),
  leaseId:z.string().nullable(),previous:z.string().nullable(),
});

export class PdfReservationConflict extends Error {}

export async function archivePdf(storage: SupabaseClient | null, bucket: string, invoice: Subject,
  source: Buffer | ((tx: Prisma.TransactionClient)=>Promise<Buffer>), name: string, purpose: "generation" | "envoi") {
  if (!storage) throw new Error("Archivage indisponible");
  const { id, societyId, tenantId, leaseId } = invoice;
  const receipt = invoice.invoiceType === "QUITTANCE";
  const path = `${receipt ? "quittances" : "invoices"}/${societyId}/${invoice.issueDate.getFullYear()}/${randomUUID()}.pdf`;
  const reserve = purpose === "generation" || (receipt && !invoice.fileUrl);
  const scope = {id,societyId,tenantId,leaseId,invoiceType:invoice.invoiceType,
    fileUrl:reserve ? null : invoice.fileUrl,updatedAt:invoice.updatedAt,
    ...(purpose==="generation" && {sentAt:null,resendEmailId:null,sentBy:null})};
  const lock = async (tx: Prisma.TransactionClient) => {
    await tx.$queryRaw`SELECT "id" FROM "Invoice" WHERE "societyId"=${societyId} AND "id"=${id} FOR UPDATE`;
    const current=await tx.invoice.findFirst({where:scope,select:{id:true}});
    if (!current) throw new PdfReservationConflict("Original déjà réservé ou dossier modifié");
  };
  const entry = {societyId,action:"GENERATE_PDF" as const,entityId:id};
  const reservationId=randomUUID();
  // Même prédicat et même rôle pour le contrôle et la clôture. Un simple
  // privilège DELETE ne suffit pas si une politique filtre la ligne.
  async function closeReservation(tx: Prisma.TransactionClient, sha256: string) {
    const count=await tx.$executeRaw`
      DELETE FROM lct_private.pdf_pending
      WHERE society_id=${societyId} AND invoice_id=${id}
        AND reservation_id=${reservationId}::uuid AND object_bucket=${bucket}
        AND object_path=${path} AND digest_sha256=${sha256} AND purpose=${purpose}
    `;
    if (count!==1) throw new PdfReservationConflict("Réservation incohérente");
    const closed=await tx.$queryRaw<{confirmed:boolean}[]>`
      SELECT true AS confirmed FROM lct_private.pdf_closed
      WHERE society_id=${societyId} AND invoice_id=${id}
        AND reservation_id=${reservationId}::uuid AND object_bucket=${bucket}
        AND object_path=${path} AND digest_sha256=${sha256} AND purpose=${purpose}
        AND tenant_id=${tenantId} AND lease_id IS NOT DISTINCT FROM ${leaseId}::text
        AND invoice_type=${invoice.invoiceType}::text
    `;
    if (closed.length!==1 || closed[0].confirmed!==true)
      throw new PdfReservationConflict("Version non attestée");
  }
  async function checkClosure(tx: Prisma.TransactionClient, sha256: string) {
    try {
      // Ne jamais valider la clôture d'essai. Toute erreur fait abandonner
      // la transaction entière, y compris si le retour au point échoue.
      await tx.$executeRaw`SAVEPOINT pdf_check_close`;
      await closeReservation(tx,sha256);
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT pdf_check_close`;
      await tx.$executeRaw`RELEASE SAVEPOINT pdf_check_close`;
      const rows=await tx.$queryRaw<{visible:boolean}[]>`
        SELECT true AS visible FROM lct_private.pdf_pending
        WHERE society_id=${societyId} AND invoice_id=${id}
          AND reservation_id=${reservationId}::uuid AND object_bucket=${bucket}
          AND object_path=${path} AND digest_sha256=${sha256} AND purpose=${purpose}
      `;
      if (rows.length!==1 || rows[0].visible!==true) throw new PdfReservationConflict();
    } catch (cause) {
      throw new PdfReservationConflict("Visibilité ou clôture de la réservation non vérifiable",{cause});
    }
  }
  // La réservation et la version sont deux traces distinctes et immuables.
  // Une panne ne doit jamais transformer une intention en PDF disponible.
  const prepared=await withPdfWriter(societyId,id,async tx=>{
    await lock(tx);
    // L'absence du registre, y compris pendant une restauration, bloque le rendu.
    const pendingRows=await tx.$queryRaw<{reservation_id:string}[]>`
      SELECT reservation_id FROM lct_private.pdf_pending
      WHERE society_id=${societyId} AND invoice_id=${id}
    `.catch((cause:unknown)=>{throw new PdfReservationConflict("Registre indisponible",{cause})});
    if (pendingRows.length) throw new PdfReservationConflict("Dépôt à rapprocher");
    if (reserve) {
      const prior=await tx.$queryRaw<{found:boolean}[]>`
        SELECT true AS found FROM lct_private.pdf_closed
        WHERE society_id=${societyId} AND invoice_id=${id} LIMIT 1
      `;
      if (prior.length) throw new PdfReservationConflict("Une version clôturée existe déjà");
    }
    const rows=await tx.auditLog.findMany({where:{...entry,OR:[
      {entity:"InvoicePdfReservation"},
      {entity:"Invoice",details:{path:["format"],equals:"pdf-version"}},
    ]},select:{id:true,entity:true,details:true}});
    const versions=rows.filter(r=>r.entity==="Invoice");
    for (const row of rows) {
      if (row.entity!=="InvoicePdfReservation") continue;
      const pending=depositProof.extend({format:z.literal("pdf-reservation")}).safeParse(row.details);
      const matches=versions.filter(v=>{
        const m=v.details;
        return m && typeof m==="object" && "reservationId" in m && m.reservationId===row.id;
      });
      const closed=depositProof.extend({format:z.literal("pdf-version")}).safeParse(matches[0]?.details);
      if (!pending.success || matches.length!==1 || !closed.success ||
          Object.keys(depositProof.shape).some(key=>{
            const field=key as keyof typeof depositProof.shape;
            return pending.data[field]!==closed.data[field];
          }))
        throw new PdfReservationConflict("Dépôt à rapprocher");
    }
    if (purpose==="generation" && versions.length) throw new PdfReservationConflict();
    const bytes=typeof source==="function" ? await source(tx) : source;
    const sha256=createHash("sha256").update(bytes).digest("hex");
    const details={purpose,storagePath:path,sha256,tenantId,leaseId,bucket,
      previous:invoice.fileUrl?.startsWith("http") ? null : invoice.fileUrl};
    // Cette ligne opérationnelle survit à la purge normale du journal.
    const inserted=await tx.$executeRaw`
      INSERT INTO lct_private.pdf_pending
        (society_id,invoice_id,reservation_id,object_bucket,object_path,digest_sha256,purpose)
      VALUES (${societyId},${id},${reservationId}::uuid,${bucket},${path},${sha256},${purpose})
      ON CONFLICT DO NOTHING
    `;
    if (inserted!==1) throw new PdfReservationConflict("Réservation concurrente");
    await checkClosure(tx,sha256);
    await tx.auditLog.create({select:{id:true},data:{...entry,id:reservationId,entity:"InvoicePdfReservation",
      details:{...details,format:"pdf-reservation"}}});
    return {bytes,details};
  });
  const {bytes,details}=prepared;
  try {
    // Nouvelle transaction après validation, y compris si le pool change
    // de connexion. En cas de refus, la réservation durable reste ouverte.
    await withPdfWriter(societyId,id,async tx=>{
      await lock(tx);
      await checkClosure(tx,details.sha256);
    });
    const {error}=await storage.storage.from(bucket).upload(path,bytes,
      {contentType:"application/pdf",upsert:false});
    if (error) throw new Error("Échec du dépôt PDF");
    return await withPdfWriter(societyId,id,async tx=>{
      await lock(tx);
      if (reserve) {
        const first=await tx.invoice.updateMany({where:scope,data:{fileUrl:path}});
        if (first.count!==1) throw new PdfReservationConflict();
      }
      await tx.auditLog.create({select:{id:true},data:{...entry,entity:"Invoice",
        details:{...details,format:"pdf-version",reservationId}}});
      if (reserve && receipt) await tx.document.create({select:{id:true},data:{
        societyId,tenantId,...(leaseId ? {leaseId} : {}),storagePath:path,fileUrl:path,fileName:name,
        category:"quittance",mimeType:"application/pdf",fileSize:bytes.length,
      }});
      // Seule la transaction validant exactement cette version libère la ligne.
      // Aucun fichier du stockage n’est supprimé.
      await closeReservation(tx,details.sha256);
      return {path,sha256:details.sha256,bytes,reservationId};
    });
  } catch (cause) {
    throw new PdfReservationConflict("Dépôt à rapprocher",{cause});
  }
}
