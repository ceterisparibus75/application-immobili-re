import { createHash } from "node:crypto";
import { env } from "./env";
import { withPdfEvidence } from "./pdf-evidence-db";
import type { Prisma } from "@/generated/prisma/client";
import { downloadSocietyStorageFile } from "./society-storage";
import { isSocietyStoragePath } from "./society-storage-path";
import { verifyDocumentMagicBytes } from "./document-upload-security";

type Invoice = {
  id: string; societyId: string; tenantId: string; leaseId: string | null;
  invoiceNumber?: string | null; invoiceType: string; fileUrl: string | null; sentAt: Date | null;
  resendEmailId: string | null; sentBy: string | null; status: string;
};
type Reference = { storagePath: string; sha256: string; binding?: string };
function reference(value: unknown, invoice: Invoice): Reference | null {
  if (!value || typeof value !== "object" || !("storagePath" in value) || !("sha256" in value)) return null;
  const {storagePath, sha256} = value;
  const folder = invoice.invoiceType === "QUITTANCE" ? "quittances" : "invoices";
  if (!isSocietyStoragePath(storagePath,folder,invoice.societyId) ||
      !/^[a-zA-Z0-9_./-]+\.pdf$/.test(storagePath) || storagePath.includes("..") ||
      typeof sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sha256)) return null;
  return {storagePath,sha256};
}

// La dernière version du dossier peut être un renvoi. Ne jamais substituer
// cette version à la première pièce envoyée au titulaire.
function originalReference(invoice: Invoice) {
  return withPdfEvidence(invoice.societyId, invoice.id, tx => readReference(invoice, tx));
}

async function readReference(invoice: Invoice, prisma: Prisma.TransactionClient) {
  const {id, societyId, tenantId, leaseId} = invoice;
  const where = {societyId,entity:"Invoice",entityId:id};
  const orderBy = [{createdAt:"asc" as const},{id:"asc" as const}];
  const sends = await prisma.auditLog.findMany({
    where:{...where,action:"SEND_EMAIL"},orderBy,select:{createdAt:true,details:true},
  });
  const sent = invoice.sentAt || invoice.sentBy || invoice.resendEmailId || ["ENVOYEE","RELANCEE"].includes(invoice.status);
  const versions = await prisma.auditLog.findMany({
    where:{...where,action:"GENERATE_PDF",details:{path:["format"],equals:"pdf-version"}},
    select:{details:true},
  });

  if (!sent && sends.length) return null;
  const proofs = !sent ? [] : await prisma.emailDeliveryProof.findMany({
      where:{societyId,invoiceId:id,entityType:{in:invoice.invoiceType==="QUITTANCE"?["Invoice","RECEIPT"]:["INVOICE"]},
        status:{notIn:["FAILED","SENDING"]}},
      select:{id:true,entityId:true,tenantId:true,leaseId:true,sentAt:true,
        attachmentStoragePath:true,attachmentSha256:true,evidence:true},
      orderBy:[{sentAt:"asc"},{id:"asc"}],
    });
  const first=proofs[0];
  if (sent && (!first || !invoice.sentAt || first.entityId!==id || first.tenantId!==tenantId ||
      first.leaseId!==leaseId || !(first.sentAt<=invoice.sentAt) ||
      (proofs[1] && +proofs[1].sentAt===+first.sentAt))) return null;

  // Le journal annuel peut disparaître par fragments. Seule une première
  // émission attestée et liée à la clôture permet de lire sans ce journal.
  const meta=first?.evidence;
  const pathOfFirst=first?.attachmentStoragePath;
  const route="/api/invoices/[id]/send-email";
  // Une preuve ancienne peut être incomplète. Aucun champ présent ne peut
  // contredire le dossier, même en l'absence de numéro de réservation.
  if (meta!=null && (typeof meta!=="object" || Array.isArray(meta) ||
      ("route" in meta && meta.route!==route) ||
      ("invoiceNumber" in meta && meta.invoiceNumber!==invoice.invoiceNumber) ||
      ("invoiceType" in meta && meta.invoiceType!==invoice.invoiceType))) return null;
  const hasContext=meta && typeof meta==="object" && !Array.isArray(meta) &&
      ("wasAlreadySent" in meta || "pdfReservationId" in meta);
  const linkedSend=versions.some(({details:d})=>d && typeof d==="object" &&
    "reservationId" in d && "storagePath" in d && d.storagePath===pathOfFirst);
  if (sent && (hasContext || linkedSend || !sends.length || !versions.length)) {
    if (!invoice.sentAt || !invoice.invoiceNumber || !pathOfFirst || !first.id) return null;
    const original=reference({storagePath:pathOfFirst,sha256:first.attachmentSha256},invoice);
    if (!original) return null;
    if (hasContext && (meta.route!==route || meta.wasAlreadySent!==false ||
        meta.invoiceType!==invoice.invoiceType || meta.invoiceNumber!==invoice.invoiceNumber)) return null;
    const rows=await prisma.$queryRaw<{
      reservation_id:string; society_id:string; invoice_id:string; tenant_id:string; lease_id:string|null;
      invoice_number:string; invoice_type:string; purpose:string; previous_path:string|null;
      object_bucket:string; object_path:string; digest_sha256:string;
    }[]>`
      SELECT c.reservation_id,c.society_id,c.invoice_id,c.tenant_id,c.lease_id,c.invoice_number,
             c.invoice_type,c.purpose,c.previous_path,c.object_bucket,c.object_path,c.digest_sha256
      FROM lct_private.pdf_closed c
      WHERE c.society_id=${societyId} AND c.invoice_id=${id}
        AND c.object_path=${pathOfFirst}
        AND NOT EXISTS (SELECT 1 FROM lct_private.pdf_pending p
                        WHERE p.society_id=c.society_id AND p.invoice_id=c.invoice_id)
      LIMIT 2
    `;
    const c=rows[0];
    if (rows.length!==1 || !c.reservation_id || c.society_id!==societyId || c.invoice_id!==id ||
        c.tenant_id!==tenantId || c.lease_id!==leaseId || c.invoice_number!==invoice.invoiceNumber ||
        c.invoice_type!==invoice.invoiceType || c.purpose!=="envoi" ||
        c.object_bucket!==(env.SUPABASE_STORAGE_BUCKET ?? "documents") ||
        c.object_path!==pathOfFirst || c.digest_sha256!==original.sha256 ||
        (hasContext && "pdfReservationId" in meta && meta.pdfReservationId!==c.reservation_id)) return null;

    let matched=0, generations=0, attested=false, confirmed=false;
    for (const {details:d} of versions) {
      if (!d || typeof d!=="object" || !("storagePath" in d)) return null;
      if ("purpose" in d && d.purpose==="generation" && ++generations>1) return null;
      if (d.storagePath!==pathOfFirst && !("reservationId" in d && d.reservationId===c.reservation_id)) continue;
      if (++matched>1 || !("reservationId" in d) || d.reservationId!==c.reservation_id ||
          !("purpose" in d) || d.purpose!==c.purpose || !("bucket" in d) || d.bucket!==c.object_bucket ||
          !("previous" in d) || d.previous!==c.previous_path || d.storagePath!==c.object_path ||
          !("sha256" in d) || d.sha256!==c.digest_sha256 || !("tenantId" in d) || d.tenantId!==tenantId ||
          !("leaseId" in d) || d.leaseId!==leaseId) return null;
    }
    const byId=new Map(proofs.map(p=>[p.id,p]));
    for (const p of proofs.slice(1)) {
      const m=p.evidence;
      if (p.tenantId!==tenantId || p.leaseId!==leaseId || p.entityId!==id ||
          p.sentAt<=invoice.sentAt || p.attachmentStoragePath===pathOfFirst ||
          !m || typeof m!=="object" || !("wasAlreadySent" in m) || m.wasAlreadySent!==true ||
          m.route!==route || m.invoiceNumber!==invoice.invoiceNumber || m.invoiceType!==invoice.invoiceType) return null;
    }
    for (const {details:d,createdAt} of sends) {
      if (!d || typeof d!=="object" || !("proofId" in d) || typeof d.proofId!=="string") return null;
      const p=byId.get(d.proofId);
      if (!p) return null;
      const initial=p.id===first.id;
      if (!initial && (+createdAt<=+invoice.sentAt ||
          sends.some(row=>+row.createdAt===+createdAt && row.details && typeof row.details==="object" &&
            "proofId" in row.details && row.details.proofId===first.id))) return null;
      if ("event" in d) {
        if (d.event!==(initial?"SEND_INVOICE_EMAIL":"RESEND_INVOICE_EMAIL") ||
            !("sentAt" in d) || typeof d.sentAt!=="string" ||
            (initial ? Date.parse(d.sentAt)!==+invoice.sentAt ||
              ("previousSentAt" in d && d.previousSentAt!==null) :
              !("previousSentAt" in d) || typeof d.previousSentAt!=="string" ||
              Date.parse(d.previousSentAt)!==+invoice.sentAt || !(Date.parse(d.sentAt)>+invoice.sentAt))) return null;
        if (initial) confirmed=true;
        if (!("storagePath" in d) && !("sha256" in d)) continue;
      }
      const ref=reference(d,invoice);
      if (!ref || ref.storagePath!==p.attachmentStoragePath || ref.sha256!==p.attachmentSha256) return null;
      if (initial && !("event" in d)) attested=true;
    }
    if (!hasContext && (!attested || !confirmed || matched!==1)) return null;
    return {...original,binding:JSON.stringify([first.id,+first.sentAt,c.reservation_id,c.previous_path,meta])};
  }
  if (!!sent !== !!sends.length) return null;

  // Les identifiants techniques ne départagent pas des événements simultanés.
  // Toutes les traces du premier instant doivent désigner une seule preuve.
  let proofId: string | undefined;
  let evidence: Reference | null = null;
  for (const row of sends) {
    if (+row.createdAt !== +sends[0].createdAt) break;
    const d = row.details;
    if (!d || typeof d !== "object" || !("proofId" in d) ||
        typeof d.proofId !== "string" || !d.proofId.trim() ||
        (proofId !== undefined && proofId !== d.proofId)) return null;
    proofId = d.proofId;
    if ("event" in d && d.event !== "SEND_INVOICE_EMAIL") return null;
    if (!("storagePath" in d) && !("sha256" in d)) continue;
    const match = reference(d, invoice);
    if (!match || (evidence && (evidence.storagePath !== match.storagePath ||
        evidence.sha256 !== match.sha256))) return null;
    evidence = match;
  }
  if (sends.length && !evidence) return null;
  const path = evidence?.storagePath ?? invoice.fileUrl;
  if (!path) return null;
  // Rechercher les autres origines de la facture avant de choisir un chemin.
  // Une clôture ne remplace jamais une preuve d’envoi. Sans journal,
  // seul un original unique, sans autre version ni incident, est admissible.
  const logged=versions[0]?.details;
  const linked=logged && typeof logged==="object" && "reservationId" in logged;
  if (!sent && (!versions.length || linked)) {
    if (versions.length>1) return null;
    if (!invoice.invoiceNumber) return null;
    const rows = await prisma.$queryRaw<{
      reservation_id:string; society_id:string; invoice_id:string; tenant_id:string; lease_id:string|null;
      invoice_number:string; invoice_type:string; purpose:string; previous_path:string|null;
      object_bucket:string; object_path:string; digest_sha256:string;
    }[]>`
      SELECT c.reservation_id,c.society_id,c.invoice_id,c.tenant_id,c.lease_id,c.invoice_number,
             c.invoice_type,c.purpose,c.previous_path,c.object_bucket,c.object_path,c.digest_sha256
      FROM lct_private.pdf_closed c
      WHERE c.society_id=${societyId} AND c.invoice_id=${id}
        AND NOT EXISTS (SELECT 1 FROM lct_private.pdf_pending p
                        WHERE p.society_id=c.society_id AND p.invoice_id=c.invoice_id)
      LIMIT 2
    `;
    const c=rows[0];
    if (rows.length!==1 || c.society_id!==societyId || c.invoice_id!==id ||
        c.tenant_id!==tenantId || c.lease_id!==leaseId || c.invoice_number!==invoice.invoiceNumber ||
        c.invoice_type!==invoice.invoiceType || c.purpose!=="generation" || c.previous_path!==null ||
        c.object_bucket!==(env.SUPABASE_STORAGE_BUCKET ?? "documents") || c.object_path!==path) return null;
    if (linked && (logged.reservationId!==c.reservation_id ||
        !("tenantId" in logged) || logged.tenantId!==c.tenant_id ||
        !("leaseId" in logged) || logged.leaseId!==c.lease_id ||
        !("storagePath" in logged) || logged.storagePath!==c.object_path ||
        !("sha256" in logged) || logged.sha256!==c.digest_sha256 ||
        !("purpose" in logged) || logged.purpose!==c.purpose ||
        !("bucket" in logged) || logged.bucket!==c.object_bucket ||
        !("previous" in logged) || logged.previous!==c.previous_path)) return null;
    return reference({storagePath:c.object_path,sha256:c.digest_sha256},invoice);
  }
  const generations = versions.filter(({details:d})=>
    d && typeof d==="object" && "purpose" in d && d.purpose==="generation");
  if (generations.length>1) return null;
  const selected = versions.filter(v=>reference(v.details,invoice)?.storagePath===path);
  if (selected.length!==1) return null;
  const details=selected[0].details;
  const version=reference(details,invoice);
  if (!version || !details || typeof details!=="object") return null;
  if (("tenantId" in details && details.tenantId!==tenantId) ||
      ("leaseId" in details && details.leaseId!==leaseId)) return null;

  if (evidence) {
    if (!proofId || !invoice.sentAt || version.sha256!==evidence.sha256) return null;
    // Un renvoi ne peut pas justifier une émission antérieure. La date de
    // création technique du journal ne remplace jamais la date métier.
    const confirmations = sends.filter(row=>{
      const d=row.details;
      return d && typeof d==="object" && "proofId" in d && d.proofId===proofId &&
        "event" in d;
    });
    for (const row of confirmations) {
      const d=row.details;
      if (!d || typeof d!=="object" || !("event" in d) || d.event!=="SEND_INVOICE_EMAIL" ||
          ("previousSentAt" in d && d.previousSentAt!==null) ||
          !("sentAt" in d) || typeof d.sentAt!=="string" ||
          Date.parse(d.sentAt)!==+invoice.sentAt) return null;
    }
    const first=proofs[0];
    if (!first || first.id!==proofId || first.entityId!==id || first.tenantId!==tenantId ||
        first.leaseId!==leaseId || first.attachmentStoragePath!==path ||
        first.attachmentSha256!==version.sha256 || !(first.sentAt<=invoice.sentAt) ||
        (proofs[1] && +proofs[1].sentAt===+first.sentAt)) return null;
  } else {
    // Sans preuve d'envoi, aucune autre version ne doit avoir été préparée.
    // Les anciennes archives sans bail nécessitent un témoin du titulaire.
    if (versions.length!==1 || !("purpose" in details) || details.purpose!=="generation" ||
        !("previous" in details) || details.previous!==null ||
        (!leaseId && !("tenantId" in details))) return null;
  }
  return version;
}

export async function readInvoiceOriginal(invoice: Invoice) {
  const version = await originalReference(invoice);
  if (!version) return null;
  const file = await downloadSocietyStorageFile(version.storagePath,invoice.societyId);
  if (!file || !verifyDocumentMagicBytes(file.buffer,"application/pdf") ||
      createHash("sha256").update(file.buffer).digest("hex") !== version.sha256) return null;
  const latest = await originalReference(invoice);
  return latest?.storagePath === version.storagePath && latest.sha256 === version.sha256 && latest.binding === version.binding
    ? new Uint8Array(file.buffer) : null;
}
