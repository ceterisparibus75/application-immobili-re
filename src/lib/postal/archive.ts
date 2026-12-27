import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { PDFDocument } from "pdf-lib";
import { prisma } from "@/lib/prisma";
import { env } from "@/lib/env";
import { createAuditLog } from "@/lib/audit";
import {
  lireLettre,
  telechargerPreuve,
  mySendingBoxDisponible,
} from "./mysendingbox-client";

export async function combinePostalPdf(
  original: Uint8Array,
  proofs: (Uint8Array | null)[],
) {
  const result = await PDFDocument.load(original);
  for (const proof of proofs) {
    if (!proof) continue;
    const doc = await PDFDocument.load(proof);
    if (!doc.getPageCount()) throw new Error("Preuve vide");
    for (const page of await result.copyPages(doc, doc.getPageIndices()))
      result.addPage(page);
  }
  return proofs.some(Boolean) ? await result.save() : original;
}

// Le verrou à durée limitée permet la reprise après interruption, sans réexpédition.
export async function archivePostal(id: string, societyId: string) {
  const lock = new Date(Date.now() + 600000);
  const claim = await prisma.postalLetter.updateMany({
    where: {
      id,
      societyId,
      state: "SENT",
      nextCheck: { lte: new Date() },
      society: { isDemo: false },
    },
    data: { nextCheck: lock },
  });
  if (!claim.count) return;
  const row = await prisma.postalLetter.findUniqueOrThrow({
    where: { id, societyId },
  });
  if (
    !row.providerId ||
    !env.NEXT_PUBLIC_SUPABASE_URL ||
    !env.SUPABASE_SERVICE_ROLE_KEY
  )
    throw new Error("Archivage indisponible");
  const storage = createClient(
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.SUPABASE_SERVICE_ROLE_KEY,
  ).storage.from(env.SUPABASE_STORAGE_BUCKET ?? "documents");
  const current = row.documentId
    ? await prisma.document.findFirst({
        where: { id: row.documentId, societyId, deletedAt: null },
        select: { id: true, storagePath: true },
      })
    : null;
  const prefix = "documents/" + societyId + "/courriers/" + id + "/";
  if (row.documentId && !current?.storagePath?.startsWith(prefix)) {
    await prisma.postalLetter.updateMany({
      where: { id, societyId, nextCheck: lock },
      data: { nextCheck: null },
    });
    return;
  }
  // Premier passage : classer immédiatement le pli même si le suivi est indisponible.
  const letter = current ? await lireLettre(row.providerId) : null;
  async function proof(existing: Uint8Array<ArrayBuffer> | null, url?: string) {
    return (
      existing ?? (url ? new Uint8Array(await telechargerPreuve(url)) : null)
    );
  }
  const filingProof = await proof(row.filingProof, letter?.filing_proof?.url);
  const deliveryProof = await proof(
    row.deliveryProof,
    letter?.delivery_proof?.url,
  );
  const returnProof = await proof(
    row.returnProof,
    letter?.return_to_sender_proof?.url,
  );
  const done =
    row.mode === "ECOPLI" || !!(filingProof && (deliveryProof || returnProof));
  const nextCheck = done
    ? null
    : new Date(Date.now() + (current ? 3600000 : 600000));
  if (
    current &&
    filingProof === row.filingProof &&
    deliveryProof === row.deliveryProof &&
    returnProof === row.returnProof
  ) {
    await prisma.postalLetter.updateMany({
      where: { id, societyId, nextCheck: lock },
      data: { nextCheck },
    });
    return;
  }
  const bytes = await combinePostalPdf(row.pdf, [
    filingProof,
    deliveryProof,
    returnProof,
  ]);
  const path = prefix + randomUUID() + ".pdf";
  const { error } = await storage.upload(path, bytes, {
    contentType: "application/pdf",
    upsert: false,
  });
  if (error) throw new Error("Stockage indisponible");
  const proofs = [
    filingProof && "dépôt",
    deliveryProof && "accusé de réception",
    returnProof && "retour",
  ]
    .filter(Boolean)
    .join(", ");
  const info = {
    fileUrl: path,
    storagePath: path,
    fileSize: bytes.length,
    description: [row.recipient, row.providerId, proofs]
      .filter(Boolean)
      .join(" · "),
  };
  const documentId = await prisma.$transaction(async (tx) => {
    const doc = current
      ? await tx.document.update({
          where: {
            id: current.id,
            societyId,
            deletedAt: null,
            storagePath: current.storagePath,
          },
          data: info,
          select: { id: true },
        })
      : await tx.document.create({
          data: {
            ...info,
            societyId,
            tenantId: row.tenantId,
            fileName:
              [
                row.environment === "test" ? "TEST" : "Courrier",
                row.mode,
                row.createdAt.toISOString().slice(0, 10),
                id.slice(0, 8),
              ].join("-") + ".pdf",
            mimeType: "application/pdf",
            category: "courrier",
          },
          select: { id: true },
        });
    await tx.postalLetter.update({
      where: { id, societyId, nextCheck: lock },
      data: {
        documentId: doc.id,
        nextCheck,
        filingProof,
        deliveryProof,
        returnProof,
      },
    });
    return doc.id;
  });
  await createAuditLog({
    societyId,
    userId: row.actorId,
    entity: "Document",
    entityId: documentId,
    action: current ? "UPDATE" : "CREATE",
    details: { postalId: id, proofs },
  });
  if (current?.storagePath) await storage.remove([current.storagePath]);
}

export async function syncPostalProofs() {
  // Une transmission interrompue requiert un rapprochement, jamais un deuxième POST.
  await prisma.postalLetter.updateMany({
    where: {
      state: "SENDING",
      nextCheck: { lte: new Date() },
      society: { isDemo: false },
    },
    data: { state: "CHECK" },
  });
  const config = mySendingBoxDisponible(true);
  if (!config.enabled) return { processed: 0, failed: 0 };
  const due = await prisma.postalLetter.findMany({
    where: {
      state: "SENT",
      environment: config.environment,
      nextCheck: { lte: new Date() },
      society: { isDemo: false },
    },
    orderBy: [{ nextCheck: "asc" }, { id: "asc" }],
    select: { id: true, societyId: true },
    take: 50,
  });
  const start = Date.now();
  let processed = 0,
    failed = 0;
  for (const row of due) {
    if (Date.now() - start > 120000) break;
    try {
      await archivePostal(row.id, row.societyId);
      processed++;
    } catch {
      failed++;
    }
  }
  return { processed, failed };
}
