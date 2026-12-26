import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import type { Transfer, TransferFile, TransferRecipient } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { runAfterResponse } from "@/lib/after-response";
import { env } from "@/lib/env";
import { generateViewerCode } from "@/lib/dataroom-viewer";
import { consumeEmailQuota } from "@/lib/email-quota";
import {
  getDataroomViewerCodeRatelimit,
  getDataroomViewerRoomRatelimit,
  getDataroomViewerVerifyRatelimit,
} from "@/lib/rate-limit";
import { safeEqual, signValues } from "@/lib/signed-token";
import { isSocietyStoragePath } from "@/lib/society-storage";
import { isSafeStoragePath } from "@/lib/storage-paths";
import {
  transferLimits,
  transferEnabled,
  transferStorage,
  transferRevision,
  TRANSFER_BUCKET,
} from "@/lib/transfer";
import { notifyTransferDownload, sendTransferCode } from "@/lib/transfer-mail";
import { validateTransferSources } from "@/lib/transfer-source";

import { depositSchema, presentationSchema } from "@/lib/transfer-details";
import { collectGrant, confirmCollected } from "@/lib/transfer-collection";
import { loadSocietyLogoDataUrl } from "@/lib/society-logo";

export const maxDuration = 60;
const operation = z.discriminatedUnion("action", [
  z.object({ action: z.literal("code") }),
  z.object({ action: z.literal("reserve"), session: z.string().max(120), file: depositSchema }),
  z.object({
    action: z.literal("confirm"),
    session: z.string().max(120),
    fileId: z.string().min(1).max(128),
  }),
  z.object({ action: z.literal("verify"), code: z.string().regex(/^\d{6}$/) }),
  z.object({
    action: z.literal("download"),
    session: z.string().max(120),
    fileId: z.string().min(1).max(128),
  }),
]);
const response = (body: unknown, status = 200) =>
  NextResponse.json(body, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
const denied = () => response({ error: "Ce transfert est indisponible ou a expiré." }, 403);
const limited = () => response({ error: "Trop de demandes. Réessayez plus tard." }, 429);
const invalid = () => response({ error: "Code invalide ou expiré." }, 400);
const badRequest = () => response({ error: "Demande invalide." }, 400);
const unavailable = () => response({ error: "Service momentanément indisponible." }, 503);

function sign(r: TransferRecipient, purpose: "code" | "session", exp: number, code = "") {
  return signValues("transfer:" + purpose, r.transferId, r.id, r.email, r.tokenHash, String(exp), code);
}

function active(t: Transfer, r: TransferRecipient) {
  return {
    id: r.id,
    transferId: r.transferId,
    email: r.email,
    tokenHash: r.tokenHash,
    revokedAt: null,
    sentAt: { not: null },
    transfer: {
      societyId: t.societyId,
      society: { isActive: true, isDemo: false },
      status: t.collection ? "DRAFT" : "READY",
      collection: !!t.collection,
      purgedAt: null,
      expiresAt: { gt: new Date(), equals: t.expiresAt },
    },
  };
}

async function requestCode(t: Transfer, r: TransferRecipient, deadline: number) {
  if (
    !(await getDataroomViewerCodeRatelimit().limit("transfer:" + r.id)).success ||
    !(await getDataroomViewerRoomRatelimit().limit("transfer:" + t.id)).success
  )
    return limited();
  if (r.lastCodeAt && Date.now() - r.lastCodeAt.getTime() < 30000) return limited();
  if (await consumeEmailQuota(t.societyId)) return limited();
  const code = generateViewerCode();
  const exp = Math.min(deadline, Date.now() + 600000);
  const codeHash = sign(r, "code", exp, code);
  const claimed = await prisma.transferRecipient.updateMany({
    where: { ...active(t, r), lastCodeAt: r.lastCodeAt },
    data: {
      codeHash,
      codeExpiresAt: new Date(exp),
      lastCodeAt: new Date(),
      attempts: 0,
    },
  });
  if (!claimed.count) return denied();
  if (!(await sendTransferCode(t.societyId, r.email, code).catch(() => false))) {
    await prisma.transferRecipient.updateMany({
      where: { id: r.id, codeHash },
      data: { codeHash: null, codeExpiresAt: null },
    });
    return response({ error: "L’envoi du code a échoué. Réessayez dans une minute." }, 502);
  }
  return response({ ok: true });
}

async function verify(
  t: Transfer & { files: TransferFile[] },
  r: TransferRecipient,
  deadline: number,
  code: string,
) {
  if (!(await getDataroomViewerVerifyRatelimit().limit("transfer:" + r.id)).success) return limited();
  if (!r.codeExpiresAt || r.codeExpiresAt <= new Date() || !r.codeHash || r.attempts >= 5) return invalid();
  const matches = safeEqual(sign(r, "code", r.codeExpiresAt.getTime(), code), r.codeHash);
  // La condition sur l’empreinte empêche deux validations simultanées du même code.
  const consumed = await prisma.transferRecipient.updateMany({
    where: {
      ...active(t, r),
      codeHash: r.codeHash,
      codeExpiresAt: { gt: new Date() },
      attempts: { lt: 5 },
    },
    data: matches ? { codeHash: null, codeExpiresAt: null, attempts: 0 } : { attempts: { increment: 1 } },
  });
  if (!matches || !consumed.count) return invalid();
  const exp = Math.min(deadline, Date.now() + 1800000);
  if (exp <= Date.now()) return denied();
  const config = presentationSchema.safeParse(t.presentation);
  const society = config.success
    ? await prisma.society.findFirst({
        where: { id: t.societyId, isActive: true, isDemo: false },
        select: { name: true, logoUrl: true },
      })
    : null;
  const brand =
    society && config.success
      ? {
          ...config.data,
          name: society.name,
          logo: config.data.showLogo ? await loadSocietyLogoDataUrl(society.logoUrl, t.societyId) : null,
        }
      : undefined;
  return response({
    ok: true,
    collection: !!t.collection,
    ...(t.collection ? { maxBytes: (await transferLimits(t.societyId)).maxBytes } : {}),
    brand,
    validForMs: Math.max(0, exp - Date.now()),
    session: exp + "." + sign(r, "session", exp),
    title: t.title,
    message: t.message ?? "",
    files: t.files.map(({ id, name, size, directory, storageRevision }) => ({
      ...(directory ? { directory } : {}),
      ...(t.collection ? { uploaded: !!storageRevision } : {}),
      id,
      name,
      size: Number(size),
    })),
  });
}

async function download(
  t: Transfer & { files: TransferFile[] },
  r: TransferRecipient,
  session: string,
  fileId: string,
  deadline: number,
) {
  const match = /^(\d{13})\.([a-f0-9]{64})$/.exec(session);
  if (!match || +match[1] <= Date.now() || !safeEqual(sign(r, "session", +match[1]), match[2]))
    return response({ error: "Session expirée. Redemandez un code." }, 401);
  const file = t.files.find((f) => f.id === fileId);
  if (!file) return denied();
  const bucket = file.documentId ? (env.SUPABASE_STORAGE_BUCKET ?? "documents") : TRANSFER_BUCKET;
  if (
    file.documentId
      ? !isSocietyStoragePath(file.path, t.societyId)
      : !isSafeStoragePath(file.path) || !file.path.startsWith(t.societyId + "/" + t.id + "/")
  )
    return denied();
  if ((await transferRevision(bucket, file.path, file.size)) !== file.storageRevision) return denied();
  const ttl = Math.min(60, Math.floor((Math.min(deadline, +match[1]) - Date.now()) / 1000));
  if (ttl < 1) return denied();
  const { data, error } = await transferStorage()
    .storage.from(bucket)
    .createSignedUrl(file.path, ttl, { download: true });
  if (error || !data?.signedUrl) return unavailable();
  const url = new URL(data.signedUrl);
  url.searchParams.set("download", file.name);
  // Après l’appel au stockage, revérifier la publication avant de communiquer l’URL.
  const [until, revision] = await Promise.all([
    validateTransferSources(t, r, t.files).catch(() => false as const),
    transferRevision(bucket, file.path, file.size),
  ]);
  if (
    until === false ||
    revision !== file.storageRevision ||
    (until && until.getTime() < deadline) ||
    Math.min(deadline, +match[1]) <= Date.now()
  )
    return denied();
  const count = await prisma.$transaction(async (tx) => {
    const valid = active(t, r);
    const changed = await tx.transferRecipient.updateMany({
      where: {
        ...valid,
        transfer: {
          ...valid.transfer,
          files: {
            some: {
              id: file.id,
              status: "CLEAN",
              path: file.path,
              digest: file.digest,
              storageRevision: file.storageRevision,
              size: file.size,
            },
            none: { status: { not: "CLEAN" } },
          },
        },
      },
      data: { downloads: { increment: 1 }, lastDownloadAt: new Date() },
    });
    if (!changed.count) return 0;
    await tx.auditLog.create({
      data: {
        societyId: t.societyId,
        action: "EXPORT",
        entity: "Transfer",
        entityId: t.id,
        details: {
          event: "DOWNLOAD_AUTHORIZED",
          recipientId: r.id,
          fileId: file.id,
        },
      },
    });
    const updated = await tx.transferRecipient.findUniqueOrThrow({
      where: { id: r.id },
      select: { downloads: true },
    });
    return updated.downloads;
  });
  if (!count) return denied();
  if (count === 1)
    runAfterResponse("transfer.notification", async () => {
      const sent = await notifyTransferDownload(t, r).catch(() => false);
      if (!sent) console.error("[transfer] Notification non confirmée");
    });
  return response({ ok: true, url: url.href });
}

export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }) {
  try {
    const { token } = await params;
    if (!transferEnabled() || !/^[a-f0-9]{64}$/.test(token)) return denied();
    if (
      req.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json" ||
      Number(req.headers.get("content-length")) > 4096
    )
      return badRequest();
    const parsed = operation.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return badRequest();
    const tokenHash = createHash("sha256").update(token).digest("hex");
    const r = await prisma.transferRecipient.findUnique({
      where: { tokenHash },
      include: { transfer: { include: { files: true } } },
    });
    if (!r || r.revokedAt || !r.sentAt) return denied();
    const t = r.transfer;
    if (
      t.status !== (t.collection ? "DRAFT" : "READY") ||
      t.purgedAt ||
      t.expiresAt <= new Date() ||
      (t.collection
        ? !!t.dataroomId || !!r.invitationId
        : !t.files.length ||
          t.files.some(
            (f) =>
              f.transferId !== t.id ||
              f.status !== "CLEAN" ||
              !f.storageRevision ||
              !f.digest ||
              !/^[0-9a-f]{64}$/.test(f.digest) ||
              f.size <= BigInt(0),
          ))
    )
      return denied();
    if (
      !(await prisma.society.findFirst({
        where: { id: t.societyId, isActive: true, isDemo: false },
        select: { id: true },
      }))
    )
      return denied();
    const until = t.collection
      ? null
      : await validateTransferSources(t, r, t.files).catch(() => false as const);
    if (until === false) return denied();
    const deadline = Math.min(t.expiresAt.getTime(), until?.getTime() ?? Infinity);
    if (deadline <= Date.now()) return denied();
    const op = parsed.data;
    switch (op.action) {
      case "code":
        return await requestCode(t, r, deadline);
      case "verify":
        return await verify(t, r, deadline, op.code);
      case "reserve":
      case "confirm": {
        if (!t.collection) return denied();
        const match = /^(\d{13})\.([a-f0-9]{64})$/.exec(op.session);
        if (!match || +match[1] <= Date.now() || !safeEqual(sign(r, "session", +match[1]), match[2]))
          return response({ error: "Session expirée." }, 401);
        try {
          if (op.action === "reserve") return response({ ok: true, ...(await collectGrant(t, r, op.file)) });
          await confirmCollected(t, r, op.fileId);
          return response({ ok: true });
        } catch {
          return response({ error: "Dépôt impossible. Vérifiez le format, la taille et les doublons." }, 409);
        }
      }
      case "download":
        if (t.collection) return denied();
        return await download(t, r, op.session, op.fileId, deadline);
    }
  } catch {
    return unavailable();
  }
}
