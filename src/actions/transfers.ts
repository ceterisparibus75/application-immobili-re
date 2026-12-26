"use server";

import { randomBytes, randomUUID } from "node:crypto";
import { depositSchema, hasCollision, presentationSchema } from "@/lib/transfer-details";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireSocietyActionContext } from "@/lib/action-society";
import { createAuditLog } from "@/lib/audit";
import {
  transferEnabled,
  transferLimits,
  uploadGrant,
  transferRevision,
  TRANSFER_BUCKET,
} from "@/lib/transfer";
import {
  resolveTransferSources,
  publishedFileName,
  usableSource,
  validUploadPath,
  validateTransferSources,
} from "@/lib/transfer-source";
import { sendTransferInvitation } from "@/lib/transfer-mail";
import { hasAllowedDocumentExtension, isAllowedDocumentMimeType } from "@/lib/document-upload-security";
import { digest } from "@/lib/dataroom-signature-policy";
import { externalGroups } from "@/lib/dataroom-policy";
import { visiblePieces, visionSelect } from "@/lib/dataroom-vision";
import { transferable } from "@/lib/dataroom-closing";

const key = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const name = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[^/\\\p{Cc}]+$/u);
const schema = z
  .object({
    title: z
      .string()
      .trim()
      .min(1)
      .max(140)
      .regex(/^[^\p{Cc}]+$/u),
    message: z.string().trim().max(2000),
    days: z
      .number()
      .int()
      .refine((n) => [7, 14, 30].includes(n)),
    emails: z.array(z.string().trim().toLowerCase().email().max(254)).max(20),
    buildingId: key.optional(),
    unitId: key.optional(),
    dataroomId: key.optional(),
    invitationIds: z.array(key).max(20).optional(),
    documentIds: z.array(key).max(50),
    collection: z.boolean().optional(),
    presentation: presentationSchema.optional(),
    files: z.array(depositSchema).max(50),
  })
  .strict();

async function manager(societyId: string, requireEnabled = true) {
  key.parse(societyId);
  const { userId } = await requireSocietyActionContext(societyId, {
    minRole: "GESTIONNAIRE",
    module: "documents",
    permission: "write",
  });
  const society = await prisma.society.findUniqueOrThrow({
    where: { id: societyId },
    select: { isDemo: true, isActive: true },
  });
  const enabled = society.isActive && !society.isDemo && transferEnabled();
  if (requireEnabled && !enabled) throw Error("Transferts indisponibles pour cette société.");
  return { userId, enabled };
}
const activeTransfers = (societyId: string, now = new Date()) => ({
  societyId,
  status: { in: ["DRAFT", "READY"] },
  purgedAt: null,
  expiresAt: { gt: now },
});
const token = () => randomBytes(32).toString("hex");
function total(files: { size: bigint }[]) {
  return files.reduce((sum, f) => sum + f.size, BigInt(0));
}
export async function createTransfer(societyId: string, input: z.input<typeof schema>) {
  const { userId } = await manager(societyId);
  const {
    title,
    collection = false,
    presentation,
    message,
    days,
    emails,
    buildingId,
    unitId,
    dataroomId,
    invitationIds = [],
    documentIds,
    files,
  } = schema.parse(input);
  const { maxBytes, maxDays } = await transferLimits(societyId);
  const count = files.length + documentIds.length;
  if (collection ? count > 0 || !!dataroomId || emails.length !== 1 : !count || count > 50 || days > maxDays)
    throw Error("Nombre de fichiers ou durée invalide.");
  if (
    dataroomId
      ? emails.length || files.length || !invitationIds.length
      : invitationIds.length || !emails.length
  )
    throw Error("Destinataires ou sources incompatibles.");
  if (buildingId)
    await prisma.building.findFirstOrThrow({ where: { id: buildingId, societyId }, select: { id: true } });
  if (unitId)
    await prisma.lot.findFirstOrThrow({
      where: { id: unitId, building: { societyId }, ...(buildingId ? { buildingId } : {}) },
      select: { id: true },
    });
  const sources = await resolveTransferSources(societyId, documentIds, dataroomId, invitationIds);
  const contacts = dataroomId
    ? sources.invitations.map((i) => ({ email: i.email, invitationId: i.id }))
    : emails.map((email) => ({ email, invitationId: null }));
  if (new Set(contacts.map((c) => c.email.toLowerCase())).size !== contacts.length)
    throw Error("Destinataire en double.");
  const id = randomUUID();
  const uploads = files.map((f) => ({
    ...f,
    id: randomUUID(),
    size: BigInt(f.size),
    path: [societyId, id, randomUUID()].join("/"),
  }));
  const items = [...uploads, ...sources.files];
  if (items.some((item) => item.size > BigInt(2_000_000_000))) throw Error("Limite de 2 Go par fichier.");
  if (total(items) > BigInt(maxBytes)) throw Error("Plafond cumulé dépassé.");
  if (hasCollision(items)) throw Error("Noms de fichiers en double.");
  if (
    items.some(
      (f) =>
        !name.safeParse(f.name).success ||
        !isAllowedDocumentMimeType(f.mime) ||
        !hasAllowedDocumentExtension(f.name, f.mime),
    )
  )
    throw Error("Format ou nom de fichier refusé.");
  const sender = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true } });
  const expiresAt = new Date(
    Math.min(Date.now() + (collection ? 2 : days) * 86400000, sources.expiresAt?.getTime() ?? Infinity),
  );
  if (expiresAt <= new Date()) throw Error("Source expirée.");
  await prisma.$transaction(
    async (tx) => {
      if ((await tx.transfer.count({ where: activeTransfers(societyId) })) >= 100)
        throw Error("100 transferts actifs. Révoquez un transfert avant d’en créer un autre.");
      await tx.transfer.create({
        data: {
          id,
          societyId,
          userId,
          senderEmail: sender.email,
          title,
          collection,
          presentation,
          message,
          buildingId,
          unitId,
          dataroomId,
          expiresAt,
          status: "DRAFT",
          files: { create: items.map((f) => ({ ...f, status: "PENDING" })) },
          recipients: { create: contacts.map((c) => ({ ...c, tokenHash: digest(token()) })) },
        },
        select: { id: true },
      });
    },
    { isolationLevel: "Serializable" },
  );
  await createAuditLog({
    societyId,
    userId,
    entity: "Transfer",
    entityId: id,
    action: "CREATE",
    details: { count, recipients: contacts.length },
  });
  return { id, uploadIds: uploads.map((f) => f.id) };
}
export async function getTransfers(societyId: string) {
  const { enabled } = await manager(societyId, false);
  const now = new Date();
  const select = {
    id: true,
    title: true,
    collection: true,
    status: true,
    expiresAt: true,
    files: {
      select: {
        id: true,
        name: true,
        directory: true,
        importedDocumentId: true,
        size: true,
        mime: true,
        status: true,
        documentId: true,
        storageRevision: true,
      },
    },
    recipients: {
      select: { id: true, email: true, downloads: true, lastDownloadAt: true, revokedAt: true, sentAt: true },
    },
  } as const;
  const [limits, active, history] = await Promise.all([
    transferLimits(societyId),
    prisma.transfer.findMany({
      where: activeTransfers(societyId, now),
      orderBy: { createdAt: "desc" },
      select,
    }),
    prisma.transfer.findMany({
      where: { societyId, purgedAt: null, OR: [{ expiresAt: { lte: now } }, { status: "REVOKED" }] },
      take: 100,
      orderBy: { createdAt: "desc" },
      select,
    }),
  ]);
  return {
    enabled,
    ...limits,
    rows: [...active, ...history.filter((h) => !active.some((a) => a.id === h.id))].map((r) => ({
      ...r,
      files: r.files.map(({ storageRevision, importedDocumentId, ...f }) => ({
        imported: !!importedDocumentId,
        ...f,
        size: Number(f.size),
        uploaded: !!f.documentId || !!storageRevision,
      })),
    })),
  };
}
async function uploadTarget(societyId: string, id: string, fileId: string) {
  await manager(societyId);
  const transfer = await prisma.transfer.findFirstOrThrow({
    where: {
      societyId,
      id: key.parse(id),
      expiresAt: { gt: new Date() },
      purgedAt: null,
      status: "DRAFT",
      dataroomId: null,
      collection: false,
    },
    include: { files: true },
  });
  const file = transfer.files.find((f) => f.id === key.parse(fileId));
  if (
    !file ||
    file.status !== "PENDING" ||
    !validUploadPath(transfer, file) ||
    total(transfer.files) > BigInt((await transferLimits(societyId)).maxBytes)
  )
    throw Error("Dépôt refusé.");
  return file;
}
export async function getTransferUpload(societyId: string, id: string, fileId: string) {
  const file = await uploadTarget(societyId, id, fileId);
  if (file.storageRevision) throw Error("Ce fichier a déjà été déposé.");
  return uploadGrant(file.path);
}
export async function confirmTransferUpload(societyId: string, id: string, fileId: string) {
  const file = await uploadTarget(societyId, id, fileId);
  const revision = await transferRevision(TRANSFER_BUCKET, file.path, file.size);
  if (file.storageRevision === revision) return;
  const updated = await prisma.transferFile.updateMany({
    where: {
      id: file.id,
      transferId: id,
      documentId: null,
      path: file.path,
      status: "PENDING",
      storageRevision: null,
      transfer: { societyId, status: "DRAFT", purgedAt: null, expiresAt: { gt: new Date() } },
    },
    data: { storageRevision: revision, nextScanAt: new Date() },
  });
  if (!updated.count) throw Error("Dépôt modifié ou indisponible.");
}
export async function sendTransfer(societyId: string, id: string, recipientId?: string) {
  const { userId } = await manager(societyId);
  const recipient = key.optional().parse(recipientId);
  const active = {
    societyId,
    id: key.parse(id),
    purgedAt: null,
    expiresAt: { gt: new Date() },
    status: { in: ["DRAFT", "READY"] },
  };
  const transfer = await prisma.transfer.findFirstOrThrow({
    where: active,
    include: {
      files: true,
      recipients: { where: { revokedAt: null, ...(recipient ? { id: recipient } : { sentAt: null }) } },
    },
  });
  if (!transfer.recipients.length) throw Error("Aucun destinataire à contacter.");
  if (transfer.collection) {
    if (transfer.status !== "DRAFT" || transfer.dataroomId || transfer.recipients.length !== 1)
      throw Error("Demande indisponible.");
  } else {
    if (
      !transfer.files.length ||
      transfer.files.some((f) => f.status !== "CLEAN" || !f.digest || !f.storageRevision) ||
      total(transfer.files) > BigInt((await transferLimits(societyId)).maxBytes)
    )
      throw Error("Analyse incomplète ou fichier refusé.");
    for (const r of transfer.recipients) await validateTransferSources(transfer, r, transfer.files);
    const ready = await prisma.transfer.updateMany({
      where: {
        ...active,
        collection: false,
        files: { every: { status: "CLEAN", digest: { not: null }, storageRevision: { not: null } } },
      },
      data: { status: "READY" },
    });
    if (!ready.count) throw Error("Transfert indisponible.");
  }
  const sendStatus = transfer.collection ? "DRAFT" : "READY";
  let failed = 0;
  for (const r of transfer.recipients) {
    const raw = token(),
      tokenHash = digest(raw);
    const target = {
      id: r.id,
      transferId: id,
      revokedAt: null,
      transfer: { societyId, status: sendStatus, purgedAt: null, expiresAt: { gt: new Date() } },
    };
    // Une relance remplace uniquement le lien de ce destinataire et annule son code.
    const claim = await prisma.transferRecipient.updateMany({
      where: { ...target, tokenHash: r.tokenHash },
      data: { tokenHash, sentAt: null, codeHash: null, codeExpiresAt: null, attempts: 0 },
    });
    if (!claim.count) {
      failed++;
      continue;
    }
    try {
      await sendTransferInvitation({ ...transfer, status: sendStatus }, { ...r, tokenHash }, raw);
      const result = await prisma.transferRecipient.updateMany({
        where: { ...target, tokenHash },
        data: { sentAt: new Date() },
      });
      if (!result.count) failed++;
    } catch {
      failed++;
    }
  }
  await createAuditLog({
    societyId,
    userId,
    entity: "Transfer",
    entityId: id,
    action: "SEND_EMAIL",
    details: { recipientId, attempted: transfer.recipients.length, failed },
  });
  if (failed) throw Error(failed + " envoi(s) non confirmé(s). Relancez les destinataires concernés.");
}
export async function revokeTransfer(societyId: string, id: string, recipientId?: string) {
  const { userId } = await manager(societyId, false);
  const recipient = key.optional().parse(recipientId);
  key.parse(id);
  await prisma.$transaction(async (tx) => {
    const result = await tx.transferRecipient.updateMany({
      where: {
        transferId: id,
        transfer: { societyId },
        revokedAt: null,
        ...(recipient ? { id: recipient } : {}),
      },
      data: { revokedAt: new Date(), codeHash: null, codeExpiresAt: null },
    });
    if (recipient && !result.count) throw Error("Destinataire indisponible.");
    await tx.transfer.updateMany({
      where: { societyId, id, recipients: { none: { revokedAt: null } } },
      data: { status: "REVOKED" },
    });
  });
  await createAuditLog({
    societyId,
    userId,
    entity: "Transfer",
    entityId: id,
    action: "UPDATE",
    details: { event: "revoke", recipientId },
  });
}

export async function getTransferSources(societyId: string, dataroomId?: string, documentIds?: string[]) {
  await manager(societyId, false);
  key.optional().parse(dataroomId);
  const [buildings, lots] = await Promise.all([
    prisma.building.findMany({
      where: { societyId },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
    prisma.lot.findMany({
      where: { building: { societyId } },
      select: { id: true, number: true, buildingId: true, building: { select: { name: true } } },
      orderBy: { number: "asc" },
    }),
  ]);
  const units = lots.map((l) => ({
    id: l.id,
    buildingId: l.buildingId,
    name: l.building.name + " · " + l.number,
  }));
  if (!dataroomId) {
    const docs = await prisma.document.findMany({
      where: {
        societyId,
        deletedAt: null,
        storagePath: { not: null },
        ...(documentIds ? { id: { in: z.array(key).max(50).parse(documentIds) } } : {}),
      },
      select: visionSelect,
      orderBy: { createdAt: "desc" },
      take: 1000,
    });
    return {
      buildings,
      units,
      documents: docs
        .filter((d) => usableSource(societyId, d) && hasAllowedDocumentExtension(d.fileName, d.mimeType))
        .map((d) => ({ id: d.id, name: d.fileName, size: d.fileSize })),
      invitations: [],
    };
  }
  const room = await prisma.dataroom.findFirstOrThrow({
    where: { societyId, id: dataroomId },
    include: {
      documents: {
        where: { document: { societyId, deletedAt: null } },
        include: { document: { select: visionSelect } },
      },
      invitations: {
        where: { revokedAt: null, expiresAt: { gt: new Date() }, openedAt: { not: null } },
        select: { id: true, email: true, groupId: true },
      },
    },
  });
  const groups = externalGroups(room);
  const invitations = room.invitations.filter((i) =>
    groups.some((g) => g.id === i.groupId && g.permission === "VIEW_DOWNLOAD"),
  );
  const documents = new Map<string, { name: string; size: number | null }>();
  for (const i of invitations) {
    const group = groups.find((g) => g.id === i.groupId);
    for (const item of visiblePieces(room, group, i)) {
      const d = item.document;
      const publicName = item.rights.digest ? publishedFileName(d) : d.fileName;
      if (
        transferable(item.rights, item.watermarkEnabled ?? room.watermarkEnabled) &&
        usableSource(societyId, d) &&
        hasAllowedDocumentExtension(publicName, d.mimeType)
      )
        documents.set(d.id, { name: publicName, size: d.fileSize });
    }
  }
  return {
    buildings,
    units,
    documents: Array.from(documents, ([id, info]) => ({ id, ...info })),
    invitations: invitations.map(({ id, email }) => ({ id, email })),
  };
}

export async function importCollectedFile(societyId: string, id: string, fileId: string, category: string) {
  const { userId } = await manager(societyId);
  const { archiveReceived } = await import("@/lib/transfer-received");
  return archiveReceived(societyId, userId, key.parse(id), key.parse(fileId), key.parse(category));
}

export async function downloadCollectedFile(societyId: string, id: string, fileId: string) {
  const { userId } = await manager(societyId);
  const { receivedUrl } = await import("@/lib/transfer-received");
  const url = await receivedUrl(societyId, key.parse(id), key.parse(fileId));
  await createAuditLog({
    societyId,
    userId,
    entity: "Transfer",
    entityId: id,
    action: "EXPORT",
    details: { event: "COLLECTION_DOWNLOAD", fileId },
  });
  return url;
}

export async function getTransferBrand(societyId: string, withLogo: boolean) {
  await manager(societyId);
  const society = await prisma.society.findUniqueOrThrow({
    where: { id: societyId },
    select: { name: true, logoUrl: true },
  });
  const { loadSocietyLogoDataUrl } = await import("@/lib/society-logo");
  const logo = withLogo === true ? await loadSocietyLogoDataUrl(society.logoUrl, societyId) : null;
  return { name: society.name, logo };
}
