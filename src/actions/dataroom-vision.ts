"use server";

import { randomUUID } from "node:crypto";
import { z } from "zod";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireSocietyActionContext } from "@/lib/action-society";
import { createAuditLog } from "@/lib/audit";
import { hasDataroomTier } from "@/lib/dataroom-entitlements";
import { externalGroups, invitationActive } from "@/lib/dataroom-policy";
import { isBankDocument } from "@/lib/bank-document";
import { downloadSocietyStorageFile } from "@/lib/society-storage";
import { digestOf, renderPage } from "@/lib/dataroom-page";
import {
  blankRules,
  visionRules,
  visionSelect,
  inspection,
  normalizedFolder,
  publication,
  renderable,
  visiblePieces,
} from "@/lib/dataroom-vision";

async function authorize(societyId: string) {
  const context = await requireSocietyActionContext(societyId, {
    minRole: "GESTIONNAIRE",
    module: "documents",
    permission: "write",
  });
  if (!(await hasDataroomTier(societyId, "BUSINESS"))) throw Error("Abonnement Pro ou Enterprise requis pour cette fonction dataroom");
  return context.userId;
}

export async function inspectVision(societyId: string, dataroomId: string, inviteId = "") {
  await authorize(societyId);
  const room = await prisma.dataroom.findFirstOrThrow({
    where: { id: dataroomId, societyId },
    select: {
      groups: true,
      templateKey: true,
      visionRules: true,
      invitationsOnly: true,
      societyId: true,
      allowDownload: true,
      invitations: {
        where: { revokedAt: null, expiresAt: { gt: new Date() } },
        select: { id: true, email: true, groupId: true, revokedAt: true, expiresAt: true },
        orderBy: { email: "asc" },
      },
      documents: {
        where: { document: { societyId, deletedAt: null } },
        include: { document: { select: visionSelect } },
        orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
      },
    },
  });
  const groups = externalGroups(room);
  const invitations = room.invitations.filter(
    (i) => invitationActive(i) && groups.some((g) => g.id === i.groupId),
  );
  const invite = invitations.find((i) => i.id === inviteId);
  const group = groups.find((g) => g.id === invite?.groupId);
  const preview =
    !invite && (room.invitationsOnly || inviteId)
      ? []
      : visiblePieces(room, group, invite).map((d) => ({
          id: d.id,
          name: d.document.fileName,
          mode: d.rights.download ? "Téléchargement" : d.rights.previewEnabled ? "Pages protégées" : "Fiche seule",
        }));
  return {
    groups,
    invitations,
    rules: visionRules.parse(room.visionRules ?? blankRules),
    preview,
    publicClosed: room.invitationsOnly,
    pieces: room.documents
      .filter((d) => !isBankDocument(d.document))
      .map((d) => ({
        id: d.id,
        section: normalizedFolder(d.section),
        name: d.document.fileName,
        hidden: d.accessLevel === "HIDDEN",
        publication: d.vision == null ? null : publication.parse(d.vision),
        versions: [d.document, ...d.document.versions]
          .filter((v) => v.societyId === societyId && !v.deletedAt)
          .sort((a, b) => b.versionNumber - a.versionNumber)
          .map((v) => ({ id: v.id, number: v.versionNumber, name: v.fileName, renderable: renderable(v) })),
      })),
  };
}

export async function saveVisionRules(societyId: string, dataroomId: string, raw: unknown) {
  const userId = await authorize(societyId);
  const rules = visionRules.parse(raw);
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Dataroom" WHERE id=${dataroomId} AND "societyId"=${societyId} FOR UPDATE`;
    const room = await tx.dataroom.findFirstOrThrow({
      where: { id: dataroomId, societyId },
      select: {
        visionRules: true,
        groups: true,
        templateKey: true,
        documents: { select: { id: true, section: true } },
        invitations: { select: { id: true } },
      },
    });
    const current = visionRules.parse(room.visionRules ?? blankRules);
    if (current.revision !== rules.revision) throw Error("Réglages modifiés. Rechargez.");
    const groups = new Set(externalGroups(room).map((g) => g.id));
    const invites = new Set(room.invitations.map((i) => i.id));
    const pieces = new Set(room.documents.map((d) => d.id));
    // Des pièces ou invitations peuvent avoir été retirées entre deux sauvegardes.
    rules.grants = rules.grants.filter(
      (g) =>
        (g.scope === "folder" ? g.key === normalizedFolder(g.key) : pieces.has(g.key)) &&
        (g.audience === "group"
          ? groups.has(g.target)
          : g.audience === "invite"
            ? invites.has(g.target)
            : g.target === ""),
    );
    rules.stages = rules.stages.filter((x) => invites.has(x.invite));
    rules.revision = randomUUID();
    await tx.dataroom.update({ where: { id: dataroomId, societyId }, data: { visionRules: rules } });
  });
  await createAuditLog({
    societyId,
    userId,
    entity: "Dataroom",
    entityId: dataroomId,
    action: "UPDATE",
    details: { event: "VISION_RULES", rules },
  });
  revalidatePath("/dataroom/" + dataroomId);
}

async function sourceFile(societyId: string, dataroomId: string, id: string, versionId: string) {
  const item = await prisma.dataroomDocument.findFirstOrThrow({
    where: { id, dataroomId, dataroom: { societyId }, document: { societyId, deletedAt: null } },
    select: { document: { select: visionSelect } },
  });
  const source = [item.document, ...item.document.versions].find(
    (v) => v.id === versionId && v.societyId === societyId && !v.deletedAt,
  );
  if (!source || isBankDocument(item.document) || !renderable(source) || !source.storagePath)
    throw Error("Fichier indisponible");
  const file = await downloadSocietyStorageFile(source.storagePath, societyId);
  if (!file || file.buffer.length > 15000000) throw Error("Fichier indisponible");
  return { source, bytes: file.buffer, digest: digestOf(file.buffer) };
}

export async function inspectPage(
  societyId: string,
  dataroomId: string,
  id: string,
  versionId: string,
  page: number,
) {
  await authorize(societyId);
  const { source, bytes, digest } = await sourceFile(societyId, dataroomId, id, versionId);
  const { fullText } = await prisma.document.findFirstOrThrow({
    where: { id: versionId, societyId, deletedAt: null },
    select: { fullText: true },
  });
  const { jpeg, total } = await renderPage(bytes, source.mimeType, page, [], "");
  return {
    image: "data:image/jpeg;base64," + Buffer.from(jpeg).toString("base64"),
    total,
    digest,
    warnings: inspection({ ...source, fullText }),
  };
}

const validation = publication.omit({ revision: true, signedOffAt: true }).extend({
  previousRevision: z.string().max(64),
  checked: z.literal(true),
  id: z.string().min(1),
  rulesRevision: z.string().max(64),
});
export async function publishVision(societyId: string, dataroomId: string, raw: unknown) {
  const userId = await authorize(societyId);
  const { id, previousRevision, rulesRevision, ...input } = validation.parse(raw);
  const { source, bytes, digest } = await sourceFile(societyId, dataroomId, id, input.versionId);
  if (digest !== input.digest || source.versionNumber !== input.versionNumber) throw Error("Source modifiée");
  const { total } = await renderPage(bytes, source.mimeType, 1, [], "");
  if (input.masks.some((m) => m.page > total)) throw Error("Masquage invalide");
  const vision = publication.parse({
    versionId: source.id,
    versionNumber: source.versionNumber,
    digest,
    title: input.title,
    masks: input.masks,
    stage: input.stage,
    mode: input.masks.length && input.mode === "DOWNLOAD" ? "PAGE" : input.mode,
    signedOffAt: new Date().toISOString(),
    revision: randomUUID(),
  });
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Dataroom" WHERE id=${dataroomId} AND "societyId"=${societyId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "DataroomDocument" WHERE id=${id} AND "dataroomId"=${dataroomId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "Document" WHERE id=${source.id} AND "societyId"=${societyId} FOR UPDATE`;
    const item = await tx.dataroomDocument.findFirstOrThrow({
      where: { id, dataroomId, dataroom: { societyId }, document: { deletedAt: null, societyId } },
      select: {
        vision: true,
        document: { select: visionSelect },
        dataroom: { select: { visionRules: true } },
      },
    });
    const previous = item.vision == null ? null : publication.parse(item.vision);
    const v = [item.document, ...item.document.versions].find((f) => f.id === source.id);
    if (
      (previous?.revision ?? "") !== previousRevision ||
      visionRules.parse(item.dataroom.visionRules ?? blankRules).revision !== rulesRevision ||
      !v ||
      v.deletedAt ||
      v.societyId !== societyId ||
      v.storagePath !== source.storagePath ||
      v.mimeType !== source.mimeType ||
      v.versionNumber !== source.versionNumber ||
      (v.expiresAt && +v.expiresAt <= Date.now()) ||
      isBankDocument(item.document)
    )
      throw Error("Contrôle de publication refusé");
    await tx.dataroomDocument.update({ where: { id }, data: { vision, accessLevel: "VISIBLE" } });
    await tx.auditLog.create({
      data: {
        societyId,
        userId,
        action: "UPDATE",
        entity: "DataroomDocument",
        entityId: id,
        details: {
          event: "PUBLISH_VERSION",
          dataroomId,
          version: vision.versionNumber,
          digest,
          maskCount: vision.masks.length,
          stage: vision.stage,
          mode: vision.mode,
        },
      },
    });
  });
  revalidatePath("/dataroom/" + dataroomId);
}

export async function folderDocuments(societyId: string, dataroomId: string) {
  await requireSocietyActionContext(societyId, {
    minRole: "GESTIONNAIRE",
    module: "documents",
    permission: "write",
  });
  const { documents } = await prisma.dataroom.findFirstOrThrow({
    where: { id: dataroomId, societyId },
    select: {
      documents: {
        where: { document: { societyId, deletedAt: null } },
        orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
        select: { section: true, accessLevel: true, document: { select: visionSelect } },
      },
    },
  });
  return documents
    .filter((row) => !isBankDocument(row.document))
    .map((row) => ({
      id: row.document.id,
      section: normalizedFolder(row.section) || "Non classé",
      name: row.document.fileName,
      hidden: row.accessLevel === "HIDDEN",
    }));
}
