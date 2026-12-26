"use server";
import { prisma } from "@/lib/prisma";
import { z } from "zod";
import { createAuditLog } from "@/lib/audit";
import { requireSocietyActionContext } from "@/lib/action-society";
import { externalGroups, invitationActive } from "@/lib/dataroom-policy";
import { visiblePieces, visionSelect } from "@/lib/dataroom-vision";
import { transferable } from "@/lib/dataroom-closing";
import { agreementRevision, signaturePolicy } from "@/lib/dataroom-signature-policy";
import { validReceipt } from "@/lib/dataroom-nda-server";
import { agreementText } from "@/lib/dataroom-nda";
import { isSocietyStoragePath } from "@/lib/society-storage";
import { isBankDocument } from "@/lib/bank-document";

export async function closingManifest(societyId: string, id: string, raw: unknown) {
  const input = z
    .object({
      scope: z.enum(["owner", "notary", "buyer"]),
      invitationId: z.string().max(128),
      selection: z.array(z.string().max(128)).max(500),
    })
    .parse(raw);
  const owner = input.scope === "owner";
  const { userId } = await requireSocietyActionContext(societyId, {
    minRole: "GESTIONNAIRE",
    module: "documents",
    permission: "write",
  });
  const room = await prisma.dataroom.findFirstOrThrow({
    where: { id, societyId },
    include: {
      society: { select: { name: true } },
      invitations: { where: { id: input.invitationId } },
      documents: {
        where: { document: { societyId, deletedAt: null } },
        orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
        take: 501,
        include: { document: { select: visionSelect } },
      },
    },
  });
  if (room.documents.length > 500) throw Error("Volume trop important");
  const invite = room.invitations[0],
    group = externalGroups(room).find((g) => g.id === invite?.groupId);
  if (!owner) {
    if (
      !group ||
      !invite ||
      !invitationActive(invite) ||
      !invite.openedAt ||
      room.status !== "ACTIF" ||
      !room.expiresAt ||
      room.expiresAt <= new Date() ||
      !room.password
    )
      throw Error("Invitation inactive");
    const policy = signaturePolicy(room.ndaDocuSign, group.id);
    if (policy === "blocked") throw Error("Règles invalides");
    if (policy) {
      await prisma.dataroomEnvelope.findFirstOrThrow({
        where: {
          dataroomId: id,
          societyId,
          invitationId: invite.id,
          email: invite.email,
          status: "COMPLETED",
          OR: [{ integrityValid: null }, { integrityValid: true }],
          completedAt: { not: null },
          signedHash: { not: null },
          certificateHash: { not: null },
          revision: agreementRevision(policy, room.name, room.society.name),
        },
        select: { id: true },
      });
    } else if (room.ndaRequired) {
      const proof = await prisma.dataroomSignature.findFirstOrThrow({
        where: { dataroomId: id, invitationId: invite.id, email: invite.email },
        orderBy: { signedAt: "desc" },
      });
      if (!validReceipt(proof, agreementText(room.society.name, room.name))) throw Error("Accord à renouveler");
    }
  }
  const list = owner
    ? room.documents.filter((d) => !isBankDocument(d.document)).map((d) => ({ ...d, rights: { digest: null } }))
    : visiblePieces(room, group, invite).filter(
        (d) =>
          transferable(d.rights, d.watermarkEnabled ?? room.watermarkEnabled) &&
          (input.scope !== "notary" || input.selection.includes(d.document.id)),
      );
  const files = list.map(({ document: d, rights }) => {
    if (!d.storagePath || !isSocietyStoragePath(d.storagePath, societyId) || !d.fileSize)
      throw Error("Fichier indisponible");
    return {
      name: d.fileName,
      storagePath: d.storagePath,
      size: d.fileSize,
      version: d.versionNumber,
      digest: rights.digest,
    };
  });
  if (!files.length || files.reduce((s, f) => s + f.size, 0) > 80000000) throw Error("Contenu vide ou trop volumineux");
  const internal = owner
    ? {
        proofs: await prisma.dataroomEnvelope.findMany({
          where: { dataroomId: id, societyId, status: "COMPLETED" },
          select: { id: true },
        }),
        signatures: await prisma.dataroomSignature.findMany({
          where: { dataroomId: id },
          omit: { challengeHash: true },
        }),
        accesses: await prisma.dataroomAccess.findMany({
          where: { dataroomId: id },
          take: 10001,
          orderBy: { createdAt: "desc" },
          select: { createdAt: true, viewerName: true, viewerEmail: true },
        }),
        events: await prisma.dataroomEvent.findMany({
          where: { invitation: { dataroomId: id } },
          take: 10001,
          orderBy: { createdAt: "desc" },
          select: { createdAt: true, kind: true, documentId: true, invitation: { select: { email: true } } },
        }),
        questions: room.qna,
        versions: room.documents
          .filter((d) => !isBankDocument(d.document))
          .map((d) => ({
            id: d.documentId,
            publication: d.vision,
            versions: d.document.versions
              .filter((v) => v.societyId === societyId && !v.deletedAt)
              .map((v) => ({ name: v.fileName, version: v.versionNumber })),
          })),
      }
    : null;
  if (internal && (internal.accesses.length > 10000 || internal.events.length > 10000)) throw Error("Volume dépassé");
  await createAuditLog({
    societyId,
    userId,
    entity: "Dataroom",
    entityId: id,
    action: "EXPORT",
    details: {
      event: "closing-manifest",
      scope: input.scope,
      count: files.length,
      invitationId: owner ? null : invite.id,
    },
  });
  return { files, internal, issued: new Date().toISOString(), recipient: owner ? room.society.name : invite.email };
}

// L'archive est locale. L'empreinte déclarée à la création permet de retrouver
// cette copie exacte, sans charger l'archive ni prétendre en certifier le contenu.
export async function registerClosingCopy(societyId: string, id: string, digest: string) {
  const { userId } = await requireSocietyActionContext(societyId, {
    minRole: "GESTIONNAIRE",
    module: "documents",
    permission: "write",
  });
  const sha256 = z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .parse(digest);
  await prisma.dataroom.findFirstOrThrow({ where: { id, societyId }, select: { id: true } });
  await prisma.auditLog.create({
    data: {
      userId,
      societyId,
      action: "EXPORT",
      entity: "Dataroom",
      entityId: id,
      details: { event: "closing-copy", sha256 },
    },
  });
}

export async function verifyClosingCopy(societyId: string, id: string, digest: string) {
  await requireSocietyActionContext(societyId, {
    minRole: "GESTIONNAIRE",
    module: "documents",
    permission: "write",
  });
  const sha256 = z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .parse(digest);
  await prisma.dataroom.findFirstOrThrow({ where: { id, societyId }, select: { id: true } });
  const copy = await prisma.auditLog.findFirst({
    where: {
      societyId,
      action: "EXPORT",
      entity: "Dataroom",
      entityId: id,
      AND: [
        { details: { path: ["event"], equals: "closing-copy" } },
        { details: { path: ["sha256"], equals: sha256 } },
      ],
    },
    orderBy: { createdAt: "asc" },
    select: { createdAt: true },
  });
  return copy?.createdAt.toISOString() ?? null;
}
