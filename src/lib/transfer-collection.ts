import { randomUUID } from "node:crypto";
import type { z } from "zod";
import type { Transfer, TransferRecipient } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { depositSchema, fileKey, hasCollision } from "./transfer-details";
import { transferLimits, transferRevision, TRANSFER_BUCKET, uploadGrant } from "./transfer";
import { validUploadPath } from "./transfer-source";
import { hasAllowedDocumentExtension, isAllowedDocumentMimeType } from "./document-upload-security";
import { isBankDocument } from "./bank-document";

const denied = () => Error("Collecte indisponible");
function open(t: Transfer, r: TransferRecipient) {
  return {
    id: t.id,
    societyId: t.societyId,
    collection: true,
    status: "DRAFT",
    purgedAt: null,
    dataroomId: null,
    expiresAt: { gt: new Date() },
    society: { isActive: true, isDemo: false },
    recipients: {
      some: {
        id: r.id,
        tokenHash: r.tokenHash,
        email: r.email,
        revokedAt: null,
        sentAt: { not: null },
        invitationId: null,
      },
    },
  };
}

export async function collectGrant(t: Transfer, r: TransferRecipient, input: z.infer<typeof depositSchema>) {
  if (
    !t.collection ||
    t.dataroomId ||
    r.invitationId ||
    r.transferId !== t.id ||
    !isAllowedDocumentMimeType(input.mime) ||
    !hasAllowedDocumentExtension(input.name, input.mime) ||
    isBankDocument({ fileName: input.name, storagePath: input.directory })
  )
    throw denied();
  const { maxBytes } = await transferLimits(t.societyId);
  const target = await prisma.$transaction(async (tx) => {
    // Sérialise le cumul et les reprises concurrentes, sans placer le réseau dans la transaction.
    await tx.$queryRaw`SELECT id FROM "Transfer" WHERE id=${t.id} AND "societyId"=${t.societyId} FOR UPDATE`;
    const current = await tx.transfer.findFirstOrThrow({ where: open(t, r), include: { files: true } });
    const reserved = current.files.find((f) => fileKey(f) === fileKey(input));
    const total = current.files.reduce((sum, f) => sum + Number(f.size), reserved ? 0 : input.size);
    if (total > Math.min(2e9, maxBytes)) throw denied();
    if (reserved) {
      if (
        !validUploadPath(t, reserved) ||
        reserved.size !== BigInt(input.size) ||
        reserved.mime !== input.mime ||
        reserved.status !== "PENDING" ||
        reserved.storageRevision
      )
        throw denied();
      return reserved;
    }
    if (current.files.length >= 50 || hasCollision([...current.files, input])) throw denied();
    return tx.transferFile.create({
      data: {
        ...input,
        transferId: t.id,
        size: BigInt(input.size),
        path: [t.societyId, t.id, randomUUID()].join("/"),
      },
    });
  });
  const grant = await uploadGrant(target.path);
  if (!(await prisma.transfer.findFirst({ where: open(t, r), select: { id: true } }))) throw denied();
  return { fileId: target.id, grant };
}

export async function confirmCollected(t: Transfer, r: TransferRecipient, fileId: string) {
  const file = await prisma.transferFile.findFirstOrThrow({
    where: { id: fileId, transferId: t.id, status: { in: ["PENDING", "CLEAN"] }, transfer: open(t, r) },
  });
  if (!validUploadPath(t, file)) throw denied();
  const revision = await transferRevision(TRANSFER_BUCKET, file.path, file.size);
  const result = await prisma.transferFile.updateMany({
    where: {
      id: fileId,
      transferId: t.id,
      status: "PENDING",
      storageRevision: null,
      path: file.path,
      transfer: open(t, r),
    },
    data: { storageRevision: revision, nextScanAt: new Date() },
  });
  if (result.count) return;
  // Une confirmation précédente peut avoir abouti sans que le navigateur reçoive la réponse.
  // Relire la version autorisée sans modifier la date de scan ni son résultat.
  const confirmed = await prisma.transferFile.findFirst({
    where: {
      id: fileId,
      transferId: t.id,
      path: file.path,
      size: file.size,
      storageRevision: revision,
      status: { in: ["PENDING", "CLEAN"] },
      transfer: open(t, r),
    },
    select: { id: true },
  });
  if (!confirmed) throw denied();
}
