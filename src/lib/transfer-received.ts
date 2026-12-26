import { createHash, randomUUID } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { env } from "@/lib/env";
import { gedCategories, gedLimit } from "./transfer-details";
import { transferStorage, transferRevision, TRANSFER_BUCKET } from "./transfer";
import { validUploadPath } from "./transfer-source";
import { isBankDocument } from "./bank-document";
import { incompatibleCategory } from "./document-classification";
import { validateDocumentUploadMetadata } from "./document-upload-security";

function available(societyId: string, id: string) {
  return {
    id,
    societyId,
    collection: true,
    status: "DRAFT",
    purgedAt: null,
    dataroomId: null,
    expiresAt: { gt: new Date() },
    society: { isActive: true, isDemo: false },
    recipients: { some: { sentAt: { not: null }, revokedAt: null } },
  };
}

async function verifiedFile(societyId: string, id: string, fileId: string) {
  const t = await prisma.transfer.findFirstOrThrow({
    where: available(societyId, id),
    include: { files: { where: { id: fileId } } },
  });
  const file = t.files[0];
  if (
    !file ||
    file.status !== "CLEAN" ||
    !file.digest ||
    !file.storageRevision ||
    !validUploadPath(t, file) ||
    isBankDocument({ fileName: file.name, storagePath: file.directory }) ||
    (await transferRevision(TRANSFER_BUCKET, file.path, file.size)) !== file.storageRevision
  )
    throw Error("Fichier indisponible.");
  return { t, file };
}

export async function receivedUrl(societyId: string, id: string, fileId: string) {
  const { t, file } = await verifiedFile(societyId, id, fileId);
  const ttl = Math.min(60, Math.floor((+t.expiresAt - Date.now()) / 1000));
  if (ttl < 1) throw Error("Accès expiré.");
  const { data, error } = await transferStorage()
    .storage.from(TRANSFER_BUCKET)
    .createSignedUrl(file.path, ttl, { download: true });
  if (error || !data?.signedUrl) throw Error("Téléchargement impossible.");
  await prisma.transfer.findFirstOrThrow({ where: available(societyId, id), select: { id: true } });
  const url = new URL(data.signedUrl);
  url.searchParams.set("download", file.name);
  return url.href;
}

export async function archiveReceived(
  societyId: string,
  userId: string,
  id: string,
  fileId: string,
  category: string,
) {
  const { t, file } = await verifiedFile(societyId, id, fileId);
  if (file.importedDocumentId) return file.importedDocumentId;
  if (
    !Object.hasOwn(gedCategories, category) ||
    incompatibleCategory({ category, fileName: file.name }) ||
    file.size > BigInt(gedLimit) ||
    !validateDocumentUploadMetadata({ fileName: file.name, fileSize: Number(file.size), mimeType: file.mime })
      .ok
  )
    throw Error("Classement ou format incompatible.");
  const storage = transferStorage().storage;
  const { data, error } = await storage.from(TRANSFER_BUCKET).download(file.path);
  if (error || data?.size !== Number(file.size)) throw Error("Copie indisponible.");
  const body = Buffer.from(await data.arrayBuffer());
  if (createHash("sha256").update(body).digest("hex") !== file.digest) throw Error("Contenu modifié.");
  const documentId = randomUUID();
  const path =
    "documents/" + societyId + "/collecte/" + documentId + "." + file.name.split(".").at(-1)!.toLowerCase();
  const ged = storage.from(env.SUPABASE_STORAGE_BUCKET ?? "documents");
  if ((await ged.upload(path, body, { contentType: file.mime, upsert: false })).error)
    throw Error("Copie impossible.");
  try {
    await prisma.$transaction(async (tx) => {
      const claim = await tx.transferFile.updateMany({
        where: {
          id: fileId,
          transferId: id,
          importedDocumentId: null,
          status: "CLEAN",
          digest: file.digest,
          storageRevision: file.storageRevision,
          transfer: { ...available(societyId, id), buildingId: t.buildingId, unitId: t.unitId },
        },
        data: { importedDocumentId: documentId },
      });
      if (!claim.count) throw Error("Classement déjà réalisé ou demande révoquée.");
      if (t.buildingId)
        await tx.building.findFirstOrThrow({ where: { id: t.buildingId, societyId }, select: { id: true } });
      if (t.unitId)
        await tx.lot.findFirstOrThrow({
          where: {
            id: t.unitId,
            building: { societyId },
            ...(t.buildingId ? { buildingId: t.buildingId } : {}),
          },
          select: { id: true },
        });
      await tx.document.create({
        data: {
          id: documentId,
          societyId,
          buildingId: t.buildingId,
          lotId: t.unitId,
          fileName: file.name,
          fileUrl: path,
          storagePath: path,
          fileSize: Number(file.size),
          mimeType: file.mime,
          category,
          userTags: ["Collecte externe"],
          aiTags: [],
          description: file.directory || null,
        },
      });
      await tx.auditLog.create({
        data: {
          societyId,
          userId,
          entity: "Document",
          entityId: documentId,
          action: "CREATE",
          details: { event: "TRANSFER_IMPORT", transferId: id, fileId },
        },
      });
    });
    return documentId;
  } catch (error) {
    // Une coupure après le commit ne doit pas rendre le document illisible.
    const attached = await prisma.document
      .findFirst({ where: { id: documentId, societyId, storagePath: path }, select: { id: true } })
      .catch(() => undefined);
    if (attached) return attached.id;
    if (attached === null) await ged.remove([path]);
    throw error;
  }
}
