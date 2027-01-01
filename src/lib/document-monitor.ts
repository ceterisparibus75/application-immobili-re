import { classificationIssue } from "./document-classification";
import { createHash } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFString, PDFHexString, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import { env } from "@/lib/env";
import { prisma } from "@/lib/prisma";
import { sendSecurityAlertEmail } from "@/lib/email";

const bucket = env.SUPABASE_STORAGE_BUCKET ?? "documents";
const day = 86400000;
const sha = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const prefix = "document-monitor:v1:";
const get = async (name: string) => (await prisma.appSetting.findUnique({
  where: { key: prefix + name }, select: { value: true },
}))?.value;
async function save(name: string, value: string) {
  const key = prefix + name;
  await prisma.appSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
}

async function notify(title: string, message: string) {
  const result = await sendSecurityAlertEmail({
    to: "contact@mygestia.immo", title, introHtml: message,
    warning: "Contrôle en lecture seule. Aucun document supprimé.",
    ctaLabel: "Ouvrir MyGestia", manageUrl: "https://app.mygestia.immo/login",
  });
  if (!result.success) throw new Error("notification");
}

type Event = { id: string; org: string; path: string; hash: string; number: string; linked: boolean };
export async function verifyHybrid(bytes: Buffer, event: Event) {
  if (sha(bytes) !== event.hash || !bytes.subarray(0, 5).equals(Buffer.from("%PDF-"))) return false;
  const pdf = await PDFDocument.load(bytes);
  const names = pdf.catalog.lookup(PDFName.of("Names"), PDFDict)
    .lookup(PDFName.of("EmbeddedFiles"), PDFDict).lookup(PDFName.of("Names"), PDFArray);
  for (let i = 0; i < names.size(); i += 2) {
    const name = names.lookup(i);
    if (!(name instanceof PDFString || name instanceof PDFHexString) || name.decodeText() !== "factur-x.xml") continue;
    const stream = names.lookup(i + 1, PDFDict).lookup(PDFName.of("EF"), PDFDict)
      .lookup(PDFName.of("F"));
    if (!(stream instanceof PDFRawStream)) return false;
    const xml = Buffer.from(decodePDFRawStream(stream).decode()).toString("utf8");
    const number = xml.match(/<rsm:ExchangedDocument>\s*<ram:ID>([^<]+)<\/ram:ID>/)?.[1];
    return !!number && number.replaceAll("&amp;", "&") === event.number &&
      xml.includes("<rsm:CrossIndustryInvoice ") && xml.trimEnd().endsWith("</rsm:CrossIndustryInvoice>");
  }
  return false;
}

async function firstInvoice(now: Date) {
  if (await get("verified")) return;
  const pinned = await get("first");
  const [event] = await prisma.$queryRaw<Event[]>`
    SELECT a.id, a."societyId" AS org, a.details->>'storagePath' AS path,
      a.details->>'sha256' AS hash, a.details->>'invoiceNumber' AS number,
      (i.id IS NOT NULL AND i."invoiceNumber"=a.details->>'invoiceNumber'
        AND i."einvoiceXmlUrl" IS NOT NULL AND
        (i."einvoiceXmlUrl"=a.details->>'storagePath' OR i."einvoiceXmlUrl" NOT LIKE 'invoices/%'
          OR EXISTS (SELECT 1 FROM "AuditLog" newer WHERE newer."entityId"=a."entityId"
            AND newer."societyId"=a."societyId" AND newer."createdAt">=a."createdAt"
            AND newer.action='GENERATE_PDF' AND newer.details->>'storagePath'=i."einvoiceXmlUrl"))) AS linked
    FROM "AuditLog" a JOIN "Society" s ON s.id=a."societyId"
    LEFT JOIN "Invoice" i ON i.id=a."entityId" AND i."societyId"=a."societyId"
    WHERE NOT s."isDemo" AND a.action='GENERATE_PDF' AND a.entity='Invoice'
      AND a.details->>'format' IN ('facturx-basic','facturx-en16931') AND a.details ? 'storagePath'
      AND a."createdAt" >= TIMESTAMP '2026-12-22 16:00:00'
      AND (${pinned ?? null}::text IS NULL OR a.id=${pinned ?? null})
    ORDER BY a."createdAt",a.id LIMIT 1`;
  if (!event && !pinned) return;
  if (!event) throw new Error("trace");
  if (!pinned) await save("first", event.id);
  if (!event.linked || !/^invoices\/[a-zA-Z0-9_-]+\/\d{4}\/[0-9a-f-]{36}_facturx\.pdf$/.test(event.path)
    || event.path.split("/")[1] !== event.org) throw new Error("référence");
  const client = createClient(env.NEXT_PUBLIC_SUPABASE_URL!, env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await client.storage.from(bucket).download(event.path);
  if (error || !data || !await verifyHybrid(Buffer.from(await data.arrayBuffer()), event)) throw new Error("document");
  await notify("MyGestia – premier Factur-X vérifié", "Référence, empreinte SHA-256, pièce XML et numéro de facture concordent.");
  await save("verified", JSON.stringify({ event: event.id, at: now.toISOString() }));
}

type Stored = { kind?: string | null; id: string; name: string; bytes: number; modified: Date };
export function review(objects: Stored[], refs: string[], now: Date) {
  const keys = new Set<string>();
  const origin = new URL(env.NEXT_PUBLIC_SUPABASE_URL!).origin;
  for (const ref of refs) {
    if (!ref) continue;
    keys.add(ref);
    try {
      if (ref.startsWith("/api/storage/view?")) {
        const path = new URL(ref, origin).searchParams.get("path");
        if (path) keys.add(path);
        continue;
      }
      if (!ref.startsWith("http")) continue;
      const url = new URL(ref, origin);
      if (url.origin !== origin) continue;
      const path = decodeURIComponent(url.pathname.replace(/^\/storage\/v1\/object\/(?:upload\/sign\/|sign\/|public\/|authenticated\/)?/, ""));
      if (url.pathname.startsWith("/storage/v1/object/") && path.startsWith(bucket + "/")) keys.add(path.slice(bucket.length + 1));

    } catch { /* Chemin brut déjà pris en compte. */ }
  }
  const candidates = objects.filter(o => !keys.has(o.name) && !o.kind && +now - +o.modified >= day);
  return {
    total: objects.length, count: candidates.length,
    bytes: candidates.reduce((n, o) => n + o.bytes, 0),
    temporary: candidates.filter(o => o.name.startsWith("temp/")).length,
    ids: candidates.map(o => o.id).sort(),
  };
}

async function inventory(now: Date) {
  const prior = JSON.parse((await get("inventory")) ?? "{}");
  if (Date.parse(prior.at) > +now - day) return;
  const objects = await prisma.$queryRaw<Stored[]>`
    WITH decisions AS (
      SELECT DISTINCT ON (details->>'objectId') details->>'objectId' AS oid, details
      FROM "AuditLog" WHERE entity='StorageReview' AND action='UPDATE'
      ORDER BY details->>'objectId', "createdAt" DESC
    )
    SELECT o.id::text, o.name, CASE WHEN d.details->>'etag'=o.metadata->>'eTag'
      AND d.details->>'storagePath'=o.name AND o.updated_at=(d.details->>'modified')::timestamptz
      THEN d.details->>'kind' END AS kind, COALESCE((metadata->>'size')::float8,0) AS bytes,
      GREATEST(created_at,updated_at) AS modified
    FROM storage.objects o LEFT JOIN decisions d ON d.oid=o.id::text WHERE bucket_id=${bucket} LIMIT 50001`;
  if (!objects.length || objects.length > 50000) throw new Error("inventaire");
  const refs = await prisma.$queryRaw<{ref: string}[]>`
    SELECT DISTINCT ref FROM (
      SELECT unnest(ARRAY["logoUrl"]) AS ref FROM "Society"
      UNION ALL SELECT unnest(ARRAY["acquisitionPdfUrl", "acquisitionPdfStoragePath"]) AS ref FROM "Building"
      UNION ALL SELECT unnest(ARRAY["fileUrl", "fileStoragePath"]) AS ref FROM "Diagnostic"
      UNION ALL SELECT unnest(ARRAY["invoiceUrl"]) AS ref FROM "Maintenance"
      UNION ALL SELECT unnest(ARRAY["managementContractUrl", "leaseFileUrl", "leaseFileStoragePath"]) AS ref FROM "Lease"
      UNION ALL SELECT unnest(ARRAY["documentUrl"]) AS ref FROM "DepositMovement"
      UNION ALL SELECT unnest(ARRAY["signedFileUrl"]) AS ref FROM "Inspection"
      UNION ALL SELECT unnest(ARRAY["fileUrl"]) AS ref FROM "InspectionPhoto"
      UNION ALL SELECT unnest(ARRAY["kbisFileUrl", "idDocumentUrl", "insuranceFileUrl", "insuranceStoragePath"]) AS ref FROM "Tenant"
      UNION ALL SELECT unnest(ARRAY["guarantorIdUrl", "deedFileUrl", "bankDocumentUrl", "gliDocumentUrl"]) AS ref FROM "Guarantee"
      UNION ALL SELECT unnest(ARRAY["fileUrl"]) AS ref FROM "TenantDocument"
      UNION ALL SELECT unnest(ARRAY["notificationFileUrl", "amendmentFileUrl"]) AS ref FROM "RentRevision"
      UNION ALL SELECT unnest(ARRAY["invoiceUrl"]) AS ref FROM "Charge"
      UNION ALL SELECT unnest("extraInvoiceUrls") FROM "Charge"
      UNION ALL SELECT unnest(ARRAY["statementFileUrl"]) AS ref FROM "ChargeRegularization"
      UNION ALL SELECT unnest(ARRAY["attachmentStoragePath"]) AS ref FROM "EmailDeliveryProof"
      UNION ALL SELECT unnest(ARRAY["fileUrl", "einvoiceXmlUrl"]) AS ref FROM "Invoice"
      UNION ALL SELECT unnest(ARRAY["fileUrl"]) AS ref FROM "Reminder"
      UNION ALL SELECT unnest(ARRAY["fileUrl"]) AS ref FROM "AnnouncementPhoto"
      UNION ALL SELECT unnest(ARRAY["fileUrl", "storagePath"]) AS ref FROM "Document"
      UNION ALL SELECT unnest(ARRAY["signedDocumentUrl", "signedDocumentStoragePath"]) AS ref FROM "SignatureRequest"
      UNION ALL SELECT unnest(ARRAY["fileUrl"]) AS ref FROM "ExpertReport"
      UNION ALL SELECT unnest(ARRAY["fileUrl"]) AS ref FROM "ConsolidatedReport"
      UNION ALL SELECT unnest(ARRAY["fileUrl"]) AS ref FROM "RentConsolidatedReport"
      UNION ALL SELECT jsonb_array_elements_text(jsonb_path_query_array("attachmentUrls", '$.** ? (@.type() == "string")')) FROM "Ticket"
      UNION ALL SELECT jsonb_array_elements_text(jsonb_path_query_array("attachmentPaths", '$.** ? (@.type() == "string")')) FROM "Ticket"
      UNION ALL SELECT jsonb_array_elements_text(jsonb_path_query_array("attachmentUrls", '$.** ? (@.type() == "string")')) FROM "TicketMessage"
      UNION ALL SELECT jsonb_array_elements_text(jsonb_path_query_array("attachmentPaths", '$.** ? (@.type() == "string")')) FROM "TicketMessage"
      UNION ALL SELECT unnest(ARRAY["reportFileUrl", "reportFileStoragePath"]) AS ref FROM "ManagementReport"
      UNION ALL SELECT unnest(ARRAY["convocationFileUrl", "pvFileUrl"]) AS ref FROM "CoproAssembly"
      UNION ALL SELECT jsonb_array_elements_text(jsonb_path_query_array("documents", '$.** ? (@.type() == "string")')) FROM "Candidate"
      UNION ALL SELECT unnest(ARRAY["storagePath"]) AS ref FROM "SupplierInboundAttachment"
      UNION ALL SELECT unnest(ARRAY["fileUrl", "storagePath", "sepaXmlUrl", "sepaXmlStoragePath", "xmlStoragePath"]) AS ref FROM "SupplierInvoice"
      UNION ALL SELECT details->>'storagePath' FROM "AuditLog" WHERE action='GENERATE_PDF' AND entity='Invoice' AND details->>'format' IN ('facturx-basic','facturx-en16931','pdf-version')
    ) AS paths WHERE ref IS NOT NULL AND ref<>'' LIMIT 100001`;
  if (!refs.length || refs.length > 100000) throw new Error("références");
  const report = review(objects, refs.map(row => row.ref), now);
  const known: Record<string, number> = {};
  for (const o of objects) if (o.kind) known[o.kind] = (known[o.kind] ?? 0) + 1;
  const gaps = await prisma.$queryRaw<{ id: string }[]>`
    WITH permanent AS (
      SELECT name FROM storage.objects WHERE bucket_id=${bucket} AND name NOT LIKE 'temp/%'
    )
    SELECT l.id FROM "Lease" l WHERE l."deletedAt" IS NULL AND l.status='EN_COURS'
      AND NOT EXISTS (SELECT 1 FROM permanent WHERE name=l."leaseFileStoragePath")
      AND NOT EXISTS (SELECT 1 FROM "Document" d JOIN permanent p ON p.name=d."storagePath"
        WHERE d."societyId"=l."societyId" AND d."leaseId"=l.id AND d.category='bail' AND d."deletedAt" IS NULL)
    UNION ALL SELECT i.id FROM "Invoice" i WHERE i."invoiceType"='QUITTANCE' AND i.status='PAYE'
      AND NOT EXISTS (SELECT 1 FROM permanent WHERE name=i."fileUrl")
      AND i."createdAt" < now() - interval '1 hour'  ORDER BY 1`;
  const missing = Array.isArray(gaps) ? gaps.map(g => g.id) : [];
  const fingerprint = sha(JSON.stringify([report.ids, missing]));
  if (fingerprint !== prior.fingerprint && (report.count || prior.count || missing.length || prior.gaps)) {
    await notify("MyGestia – inventaire des fichiers à examiner",
      `${report.count} fichiers de 24 h ou plus sans référence identifiée, dont ${report.temporary} temporaires. Volume : ${report.bytes} octets. Dossiers sans fichier permanent (baux et quittances) : ${missing.length}. Vérification humaine nécessaire.`);
  }
  await save("inventory", JSON.stringify({ ...report, known, gaps: missing.length, fingerprint, at: now.toISOString() }));
}

// Contrôle quotidien en lecture seule. La GED recalcule les alertes sur les seules pièces visibles.
export async function reviewCategories(now: Date) {
  const prior = JSON.parse((await get("classification")) ?? "{}");
  if (Date.parse(prior.at) > +now - day) return;
  let scanned = 0, pending = 0, cursor = "";
  for (;;) {
    const rows = await prisma.document.findMany({
      where: { deletedAt: null, ...(cursor ? { id: { gt: cursor } } : {}) },
      select: { id: true, fileName: true, category: true, syndicEvidence: { select: { kind: true } } },
      orderBy: { id: "asc" }, take: 500,
    });
    scanned += rows.length;
    pending += rows.filter(row => classificationIssue(row)).length;
    if (rows.length < 500) break;
    cursor = rows[rows.length - 1].id;
  }
  await save("classification", JSON.stringify({ at: now.toISOString(), scanned, pending }));
}

export async function monitor(now: Date) {
  const lease = prefix + "lease";
  const claimed = await prisma.$executeRaw`
    INSERT INTO "BankJobStatus" (id,"checkedAt",healthy) VALUES (${lease},${now},true)
    ON CONFLICT (id) DO UPDATE SET "checkedAt"=excluded."checkedAt"
    WHERE "BankJobStatus"."checkedAt" < ${new Date(+now - 90000)}`;
  if (!claimed) return true;
  // Un incident sur un contrôle ne bloque pas l’autre.
  const results = await Promise.allSettled([firstInvoice(now), inventory(now), reviewCategories(now)]);
  const failed = results[0].status === "rejected" ? "Factur-X" : "";
  const missing = results[1].status === "rejected" ? "inventaire" : "";
  const reason = [failed, missing, results[2].status === "rejected" ? "classement" : ""].filter(Boolean).join(" et ");
  const previous = JSON.parse((await get("incident")) ?? "{}");
  if (reason && (previous.reason !== reason || Date.parse(previous.at) <= +now - 6 * 3600000)) {
    await notify("MyGestia – contrôle documentaire en échec", `Échec du contrôle ${reason}. Nouvel essai automatique dans cinq minutes.`);
    await save("incident", JSON.stringify({ reason, at: now.toISOString() }));
  } else if (!reason && previous.reason) {
    await save("incident", "{}");
  }
  return !reason;
}
