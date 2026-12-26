import type { Transfer, TransferRecipient, TransferFile } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { hasAllowedDocumentExtension } from "@/lib/document-upload-security";
import { isBankDocument } from "@/lib/bank-document";
import { isSocietyStoragePath } from "@/lib/society-storage";
import { isSafeStoragePath } from "@/lib/storage-paths";
import { externalGroups, invitationActive } from "@/lib/dataroom-policy";
import { visiblePieces, visionSelect, publication } from "@/lib/dataroom-vision";
import { transferable } from "@/lib/dataroom-closing";
import { agreementRevision, digest, signaturePolicy } from "@/lib/dataroom-signature-policy";
import { validReceipt } from "@/lib/dataroom-nda-server";
import { agreementText } from "@/lib/dataroom-nda";

const denied = () => Error("Source indisponible ou autorisations modifiées.");
export type SourceFile = Pick<
  TransferFile,
  "name" | "path" | "size" | "mime" | "sourceRevision" | "documentId" | "digest"
>;

type Stored = {
  id: string;
  societyId: string;
  fileName: string;
  storagePath: string | null;
  fileSize: number | null;
  mimeType: string | null;
  versionNumber: number;
  expiresAt: Date | null;
  deletedAt: Date | null;
};
export function usableSource(societyId: string, d: Stored) {
  return (
    d.societyId === societyId &&
    !d.deletedAt &&
    !!d.fileSize &&
    d.fileSize > 0 &&
    !!d.mimeType &&
    !!d.storagePath &&
    isSocietyStoragePath(d.storagePath, societyId) &&
    (!d.expiresAt || d.expiresAt > new Date()) &&
    !isBankDocument(d)
  );
}

// Ne jamais réintroduire le nom interne de la GED dans le titre destiné au visiteur.
export function publishedFileName(d: Pick<Stored, "fileName" | "mimeType">) {
  if (hasAllowedDocumentExtension(d.fileName, d.mimeType)) return d.fileName;
  const ext = [".pdf", ".jpg", ".png", ".webp", ".doc", ".docx"].find((e) =>
    hasAllowedDocumentExtension("file" + e, d.mimeType),
  );
  return ext ? d.fileName + ext : d.fileName;
}

function source(
  societyId: string,
  d: Stored,
  revision: unknown = null,
  hash: string | null = null,
): SourceFile {
  if (!usableSource(societyId, d)) throw denied();
  return {
    documentId: d.id,
    name: hash ? publishedFileName(d) : d.fileName,
    path: d.storagePath!,
    size: BigInt(d.fileSize!),
    mime: d.mimeType!,
    sourceRevision: digest(JSON.stringify([d.id, d.versionNumber, revision])),
    digest: hash,
  };
}

function expiry(dates: (Date | null | undefined)[]) {
  const values = dates.filter((v): v is Date => !!v);
  return values.length ? new Date(Math.min(...values.map(Number))) : null;
}

// Même résolution pour la création, la relance et chaque accès externe.
// Les identifiants sont ceux des documents racines, le chemin est celui de la version publiée.
export async function resolveTransferSources(
  societyId: string,
  documentIds: string[],
  dataroomId?: string | null,
  invitationIds: string[] = [],
) {
  const where = { societyId, deletedAt: null, id: { in: documentIds } };
  if (!dataroomId) {
    if (invitationIds.length) throw denied();
    const docs = documentIds.length ? await prisma.document.findMany({ where, select: visionSelect }) : [];
    if (docs.length !== documentIds.length) throw denied();
    return {
      files: docs.map((d) => source(societyId, d)),
      invitations: [],
      expiresAt: expiry(docs.map((d) => d.expiresAt)),
    };
  }
  if (!invitationIds.length || !documentIds.length) throw denied();
  const room = await prisma.dataroom.findFirst({
    where: { id: dataroomId, societyId },
    include: {
      society: { select: { name: true } },
      invitations: { where: { id: { in: invitationIds } } },
      documents: { where: { document: where }, include: { document: { select: visionSelect } } },
    },
  });
  if (
    !room ||
    !room.password ||
    room.status !== "ACTIF" ||
    !room.expiresAt ||
    room.expiresAt <= new Date() ||
    room.invitations.length !== invitationIds.length ||
    room.documents.length !== documentIds.length
  )
    throw denied();
  const dates: (Date | null)[] = [room.expiresAt];
  const groups = externalGroups(room);
  const revision = digest(
    JSON.stringify([
      room.shareToken,
      room.password,
      room.visionRules,
      room.ndaDocuSign,
      room.ndaRequired,
      groups,
    ]),
  );
  let files: SourceFile[] = [];
  for (const invite of room.invitations) {
    const group = groups.find((g) => g.id === invite.groupId);
    if (!group || !invitationActive(invite) || !invite.openedAt) throw denied();
    dates.push(invite.expiresAt);
    const config = signaturePolicy(room.ndaDocuSign, group.id);
    if (config === "blocked") throw denied();
    const identity = { dataroomId, invitationId: invite.id, email: invite.email };
    if (config) {
      const envelope = await prisma.dataroomEnvelope.findFirst({
        where: {
          ...identity,
          societyId,
          status: "COMPLETED",
          OR: [{ integrityValid: null }, { integrityValid: true }],
          completedAt: { not: null },
          signedHash: { not: null },
          certificateHash: { not: null },
          revision: agreementRevision(config, room.name, room.society.name),
        },
        select: { id: true },
      });
      if (!envelope) throw denied();
    } else if (room.ndaRequired) {
      const receipt = await prisma.dataroomSignature.findFirst({
        where: identity,
        orderBy: { signedAt: "desc" },
      });
      if (!receipt || !validReceipt(receipt, agreementText(room.society.name, room.name))) throw denied();
    }
    const allowed = visiblePieces(room, group, invite).filter((d) =>
      transferable(d.rights, d.watermarkEnabled ?? room.watermarkEnabled),
    );
    if (allowed.length !== documentIds.length) throw denied();
    if (!files.length)
      files = allowed.map((item) => {
        const d = item.document;
        const published = item.vision == null ? null : publication.parse(item.vision);
        dates.push(d.expiresAt);
        if (published && published.versionId !== d.id)
          dates.push(d.versions.find((v) => v.id === published.versionId)!.expiresAt);
        return source(
          societyId,
          d,
          [revision, item.id, item.vision, item.visibleToGroups, item.section, item.accessLevel],
          item.rights.digest,
        );
      });
  }
  return {
    files,
    invitations: room.invitations.map(({ id, email }) => ({ id, email })),
    expiresAt: expiry(dates),
  };
}

export function validUploadPath(transfer: Transfer, file: TransferFile) {
  return (
    !transfer.dataroomId &&
    !file.documentId &&
    !file.sourceRevision &&
    file.transferId === transfer.id &&
    isSafeStoragePath(file.path) &&
    file.path.startsWith(transfer.societyId + "/" + transfer.id + "/") &&
    /^[0-9a-f-]{36}$/.test(file.path.split("/")[2]) &&
    file.path.split("/").length === 3
  );
}

export async function validateTransferSources(
  transfer: Transfer,
  recipient: TransferRecipient,
  files: TransferFile[],
): Promise<Date | null> {
  if (
    !files.length ||
    recipient.transferId !== transfer.id ||
    recipient.revokedAt ||
    !!transfer.dataroomId !== !!recipient.invitationId ||
    files.some((f) => f.transferId !== transfer.id || (!f.documentId && !validUploadPath(transfer, f)))
  )
    throw denied();
  const docs = files.filter((f) => f.documentId);
  const fresh = await resolveTransferSources(
    transfer.societyId,
    docs.map((f) => f.documentId!),
    transfer.dataroomId,
    recipient.invitationId ? [recipient.invitationId] : [],
  );
  if (recipient.invitationId && fresh.invitations[0]?.email !== recipient.email) throw denied();
  for (const file of docs) {
    const current = fresh.files.find((d) => d.documentId === file.documentId);
    if (
      !current ||
      current.path !== file.path ||
      current.name !== file.name ||
      current.mime !== file.mime ||
      current.size !== file.size ||
      current.sourceRevision !== file.sourceRevision ||
      (current.digest && current.digest !== file.digest)
    )
      throw denied();
  }
  return fresh.expiresAt;
}

export async function validateTransferSource(
  transfer: Transfer,
  recipient: TransferRecipient,
  file: TransferFile,
) {
  return validateTransferSources(transfer, recipient, [file]);
}
