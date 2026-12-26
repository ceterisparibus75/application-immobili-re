import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getDataroomViewer } from "@/lib/dataroom-share-access";
import { visiblePieces } from "@/lib/dataroom-vision";
import { dataroomTier } from "@/lib/dataroom-entitlements";
import { activeSeconds, guestOperation, readWorkspace } from "@/lib/dataroom-workspace";
import { downloadSocietyStorageFile } from "@/lib/society-storage";
import { readPdfPages } from "@/lib/document-fulltext";
import { consumeAiQuota } from "@/lib/ai-quota";
import { reviewRoomInventory } from "@/lib/document-ai";
import { pageRequest, verifiedCitations } from "@/lib/dataroom-citations";
import { indexationPages, indexInstructions } from "@/lib/dataroom-indexation-assistant";
import { relevance, type SearchHit } from "@/lib/dataroom-relevance";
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
export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }) {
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
    d.document.fileSize > 0 &&
    d.document.fileSize <= 5000000;
  const searchable = docs.filter((d) => eligible(d, room.watermarkEnabled));
  const aiAllowed =
    tier === "ENTERPRISE" &&
    presentation.enabledAI &&
    (op.kind === "load" || op.kind === "query" || op.kind === "rank") &&
    (await isSocietyAiEnabled(room.societyId));
  // A change of edition, eligibility or identity invalidates the whole conversation.
  const signature = (pieces: typeof searchable) =>
    createHash("sha256")
      .update(
        JSON.stringify([
          room.societyId,
          room.id,
          group.id,
          invite.id,
          invite.email,
          pieces
            .map(({ document: d, rights }) => [
              d.id,
              d.fileName,
              d.versionNumber,
              d.fileSize,
              d.storagePath,
              rights.digest,
            ])
            .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
        ]),
      )
      .digest("hex");
  const assistantScope = aiAllowed ? signature(searchable) : undefined;
  const scope = { dataroomId: room.id, invitationId: invite.id };
  if (op.kind === "load") {
    const personal = await prisma.dataroomPersonal.findMany({
      where: { ...scope, documentId: { in: docs.map((d) => d.document.id) } },
      select: personalSelect,
    });
    // Already verified by getDataroomViewer. The browser only uses this shorter lifetime to clear private state.
    const expiry = Number(req.headers.get("x-viewer-token")?.split(".")[1]);
    const validForMs = Math.min(expiry, Number(invite.expiresAt), Number(room.expiresAt)) - Date.now();
    return json({
      validForMs: Number.isFinite(validForMs) ? Math.max(0, validForMs) : 0,
      personal,
      tracking,
      assistantScope,
      searchable: aiAllowed ? searchable.map((d) => d.document.id) : [],
    });
  }
  if (op.kind === "query" || op.kind === "rank") {
    if (
      !aiAllowed ||
      ((op.kind === "rank" || op.specialist || op.previous.length || op.scope) && op.scope !== assistantScope)
    )
      return denied();
    if (op.kind === "query" && op.references.length && (!op.scope || !op.previous.length)) return denied();
    const selected = searchable.filter((d) => op.ids.includes(d.document.id));
    if (selected.length !== op.ids.length) return denied();
    // The local search pass never invokes an AI service.
    if (op.kind === "query" && (await consumeAiQuota(room.societyId)))
      return json({ error: "Assistant indisponible ou quota atteint." }, 429);
    const recheck = async () => {
      if (req.signal.aborted) return denied();
      const fresh = await getDataroomViewer(req, token);
      if (fresh instanceof NextResponse) return fresh;
      if (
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
      const current = visiblePieces(fresh.dataroom, fresh.group, fresh.invite).filter((d) =>
        eligible(d, fresh.dataroom.watermarkEnabled),
      );
      return signature(current) === assistantScope ? null : denied();
    };
    try {
      const sources = [];
      const hits: SearchHit[] = [];
      for (const d of selected) {
        if (req.signal.aborted) return denied();
        const file = await downloadSocietyStorageFile(d.document.storagePath!, room.societyId);
        if (
          !file ||
          file.buffer.length !== d.document.fileSize ||
          (d.rights.digest && createHash("sha256").update(file.buffer).digest("hex") !== d.rights.digest)
        )
          return denied();
        const pages = await readPdfPages(file.buffer).catch(() => [] as string[]);
        const readable = pages.some((page) => page.trim());
        if (op.kind === "rank") {
          const markers = op.specialist ? indexationPages(pages) : [];
          const weight = markers.reduce(
            (best, m) => Math.max(best, (m.indices.length ? 25 : 0) + m.signals.length * 8),
            0,
          );
          hits.push({
            ...(op.specialist ? { markers } : {}),
            id: d.document.id,
            readable,
            score: readable ? weight + relevance(pages, d.document.fileName, op.question, op.previous) : 0,
          });
        } else if (readable) sources.push({ id: d.document.id, pages });
      }
      const invalidated = await recheck();
      if (invalidated) return invalidated;
      if (op.kind === "rank") return json({ hits });
      if (!sources.length) return json({ error: "Aucun texte lisible sur les PDF choisis." }, 422);
      const request = pageRequest(sources, op.question, op.previous, op.references);
      const answer = await reviewRoomInventory(
        request.payload,
        op.specialist ? indexInstructions + " " + request.instructions : request.instructions,
      );
      const revoked = await recheck();
      if (revoked) return revoked;
      const citations = verifiedCitations(sources, answer);
      if (!citations.length)
        return json({ error: "Aucune citation vérifiable dans les pages analysées." }, 422);
      return json({ citations, ...(op.scope && { analysed: sources.map((source) => source.id) }) });
    } catch {
      return json({ error: "Impossible de lire la sélection. Réduisez le nombre de PDF." }, 503);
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
            seconds: (current?.seconds ?? 0) + activeSeconds(current?.lastActive ?? null, now),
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
