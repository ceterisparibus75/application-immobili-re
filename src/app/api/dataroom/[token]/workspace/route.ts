import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getDataroomViewer } from "@/lib/dataroom-share-access";
import { visiblePieces } from "@/lib/dataroom-vision";
import { dataroomTier } from "@/lib/dataroom-entitlements";
import {
  activeSeconds,
  guestOperation,
  readWorkspace,
} from "@/lib/dataroom-workspace";
import { downloadSocietyStorageFile } from "@/lib/society-storage";
import { readPdfPages } from "@/lib/document-fulltext";
import { consumeAiQuota } from "@/lib/ai-quota";
import { reviewRoomInventory } from "@/lib/document-ai";
import { pageRequest, verifiedCitations } from "@/lib/dataroom-citations";
import { isSocietyAiEnabled } from "@/lib/society-ai";

export const maxDuration = 60;
const json = (value: unknown, status = 200) =>
  NextResponse.json(value, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
const denied = () => json({ error: "Accès indisponible." }, 403);
const personalSelect = {
  documentId: true,
  note: true,
  favorite: true,
  reviewed: true,
  updatedAt: true,
} as const;
export async function POST(
  req: Request,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;
  if (!token.startsWith("i-")) return denied();
  const viewer = await getDataroomViewer(req, token);
  if (viewer instanceof NextResponse) return viewer;
  const { dataroom: room, invite, group } = viewer;
  if (!invite || !group || !viewer.viewerEmailVerified) return denied();
  const parsed = guestOperation.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "Demande invalide." }, 400);
  const op = parsed.data;
  const { presentation } = readWorkspace(room.workspace);
  const tier = await dataroomTier(room.societyId);
  const tracking = presentation.tracking && tier !== "PRO";
  const docs = visiblePieces(room, group, invite);
  const eligible = (d: (typeof docs)[number], watermark: boolean) =>
    !(d.watermarkEnabled ?? watermark) &&
    d.rights.download &&
    !d.rights.masks.length &&
    d.document.mimeType === "application/pdf" &&
    d.document.storagePath &&
    d.document.fileSize &&
    d.document.fileSize <= 5000000;
  const searchable = docs.filter((d) => eligible(d, room.watermarkEnabled));
  const aiAllowed = tier === "ENTERPRISE" && presentation.enabledAI &&
    (op.kind === "load" || op.kind === "query") && await isSocietyAiEnabled(room.societyId);
  const scope = { dataroomId: room.id, invitationId: invite.id };
  if (op.kind === "load") {
    const personal = await prisma.dataroomPersonal.findMany({
      where: { ...scope, documentId: { in: docs.map((d) => d.document.id) } },
      select: personalSelect,
    });
    return json({
      personal,
      tracking,
      searchable: aiAllowed ? searchable.map((d) => d.document.id) : [],
    });
  }
  if (op.kind === "query") {
    if (!aiAllowed) return denied();
    const selected = searchable.filter((d) => op.ids.includes(d.document.id));
    if (selected.length !== op.ids.length) return denied();
    if (await consumeAiQuota(room.societyId))
      return json({ error: "Assistant indisponible ou quota atteint." }, 429);
    try {
      const sources = [];
      for (const d of selected) {
        const file = await downloadSocietyStorageFile(
          d.document.storagePath!,
          room.societyId,
        );
        if (
          !file ||
          file.buffer.length !== d.document.fileSize ||
          (d.rights.digest &&
            createHash("sha256").update(file.buffer).digest("hex") !==
              d.rights.digest)
        )
          return denied();
        const pages = await readPdfPages(file.buffer);
        if (pages.some(page => page.trim())) sources.push({ id: d.document.id, pages });
      }
      if (!sources.length)
        return json({ error: "Aucun texte lisible sur les PDF choisis." }, 422);
      if (!(await isSocietyAiEnabled(room.societyId))) return denied();
      const request = pageRequest(sources, op.question);
      const answer = await reviewRoomInventory(request.payload, request.instructions);
      // A revoked invitation or change of publication during generation cancels the answer.
      const fresh = await getDataroomViewer(req, token);
      if (
        fresh instanceof NextResponse ||
        !fresh.viewerEmailVerified ||
        fresh.invite?.id !== invite.id ||
        fresh.invite.email !== invite.email ||
        fresh.group?.id !== group.id ||
        fresh.dataroom.id !== room.id ||
        fresh.dataroom.societyId !== room.societyId ||
        (await dataroomTier(room.societyId)) !== "ENTERPRISE" ||
        !readWorkspace(fresh.dataroom.workspace).presentation.enabledAI ||
        !(await isSocietyAiEnabled(room.societyId))
      )
        return denied();
      const now = visiblePieces(fresh.dataroom, fresh.group, fresh.invite);
      if (
        selected.some(
          (d) =>
            !now.some(
              (n) =>
                n.document.id === d.document.id &&
                n.document.storagePath === d.document.storagePath &&
                eligible(n, fresh.dataroom.watermarkEnabled) &&
                n.document.fileSize === d.document.fileSize &&
                n.rights.digest === d.rights.digest,
            ),
        )
      )
        return denied();
      const citations = verifiedCitations(sources, answer);
      if (!citations.length) return json({ error: "Aucune citation vérifiable dans les pages analysées." }, 422);
      return json({ citations });
    } catch {
      return json(
        {
          error: "Impossible de lire la sélection. Réduisez le nombre de PDF.",
        },
        503,
      );
    }
  }
  if (!docs.some((d) => d.document.id === op.documentId)) return denied();
  if (op.kind === "pulse" && !tracking) return denied();
  const key = { ...scope, documentId: op.documentId };
  const row = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Dataroom" WHERE id=${room.id} FOR SHARE`;
    await tx.$queryRaw`SELECT id FROM "DataroomInvitation" WHERE id=${invite.id} AND "dataroomId"=${room.id} FOR UPDATE`;
    if (
      !(await tx.dataroomInvitation.findFirst({
        where: {
          id: invite.id,
          dataroomId: room.id,
          groupId: group.id,
          email: invite.email,
          revokedAt: null,
          expiresAt: { gt: new Date() },
          room: {
            societyId: room.societyId,
            shareToken: room.shareToken,
            password: room.password,
            updatedAt: room.updatedAt,
            status: "ACTIF",
            expiresAt: { gt: new Date() },
          },
        },
        select: { id: true },
      }))
    )
      return null;
    const current = await tx.dataroomPersonal.findFirst({ where: key });
    if (
      op.kind === "save" &&
      (current?.updatedAt.toISOString() ?? null) !== op.revision &&
      (current?.favorite || current?.reviewed || current?.note || op.revision)
    )
      return null;
    const now = new Date();
    const changes =
      op.kind === "pulse"
        ? {
            lastActive: now,
            seconds:
              (current?.seconds ?? 0) +
              activeSeconds(current?.lastActive ?? null, now),
            updatedAt: current?.updatedAt ?? now,
          }
        : {
            favorite: op.favorite,
            note: op.note,
            reviewed: op.reviewed,
            updatedAt: now,
          };
    return current
      ? tx.dataroomPersonal.update({
          where: { id: current.id },
          data: changes,
          select: personalSelect,
        })
      : tx.dataroomPersonal.create({
          data: { ...key, ...changes },
          select: personalSelect,
        });
  });
  return row
    ? json(op.kind === "pulse" ? { ok: true } : row)
    : json({ error: "La fiche a changé. Rechargez votre espace." }, 409);
}
