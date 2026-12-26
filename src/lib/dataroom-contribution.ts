import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { createClient } from "@supabase/supabase-js";
import { env } from "@/lib/env";
import { validateDocumentUploadMetadata, verifyDocumentMagicBytes } from "./document-upload-security";
import { isBankDocument } from "./bank-document";
import { externalGroups } from "./dataroom-policy";

const limit = 4000000;
export async function receiveContribution(req: Request, invitationId: string, dataroomId: string, societyId: string) {
  const refuse = (error: string, status = 400) => NextResponse.json({ error }, { status });
  const length = Number(req.headers.get("content-length"));
  if (!(length > 0 && length < limit + 16384)) return refuse("Limite de dépôt de 4 Mo.");
  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (
    !(file instanceof File) ||
    !file.size ||
    file.size > limit ||
    file.name.length > 180 ||
    /[\\/]/.test(file.name) ||
    isBankDocument({ fileName: file.name })
  )
    return refuse("Pièce non admissible.");
  const valid = validateDocumentUploadMetadata({ fileName: file.name, fileSize: file.size, mimeType: file.type });
  if (!valid.ok || !["application/pdf", "image/jpeg", "image/png"].includes(valid.mimeType))
    return refuse("Déposez un PDF, un PNG ou un JPEG.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!verifyDocumentMagicBytes(bytes, valid.mimeType)) return refuse("Format de fichier incohérent.");
  if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return refuse("Stockage indisponible.", 503);
  if ((await prisma.dataroomEvent.count({ where: { invitationId, kind: "upload" } })) >= 20)
    return refuse("Limite de vingt dépôts atteinte.", 409);
  const storage = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY).storage.from(
    env.SUPABASE_STORAGE_BUCKET ?? "documents",
  );
  const path =
    "documents/" +
    societyId +
    "/dataroom/" +
    randomUUID() +
    "." +
    ({ "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png" } as Record<string, string>)[valid.mimeType];
  const result = await storage.upload(path, bytes, { contentType: valid.mimeType, upsert: false });
  if (result.error) return refuse("Dépôt impossible.", 503);
  try {
    const saved = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Dataroom" WHERE id=${dataroomId} AND "societyId"=${societyId} FOR UPDATE`;
      const invite = await tx.dataroomInvitation.findFirst({
        where: {
          id: invitationId,
          dataroomId,
          revokedAt: null,
          expiresAt: { gt: new Date() },
          room: {
            societyId,
            status: "ACTIF",
            expiresAt: { gt: new Date() },
            password: { not: null },
            society: { isDemo: false, isActive: true },
          },
        },
        include: { room: true },
      });
      if (
        !invite ||
        !externalGroups(invite.room).some((g) => g.id === invite.groupId && g.permission === "CONTRIBUTE") ||
        (await tx.dataroomEvent.count({ where: { invitationId, kind: "upload" } })) >= 20
      )
        return false;
      const last = await tx.dataroomDocument.aggregate({ where: { dataroomId }, _max: { sortOrder: true } });
      const doc = await tx.document.create({
        data: {
          societyId,
          fileName: file.name,
          fileUrl: path,
          storagePath: path,
          fileSize: file.size,
          mimeType: valid.mimeType,
          category: "autre",
          aiTags: [],
          userTags: ["Dépôt externe"],
        },
      });
      await tx.dataroomDocument.create({
        data: {
          dataroomId,
          documentId: doc.id,
          section: "Dépôts à vérifier",
          accessLevel: "HIDDEN",
          sortOrder: (last._max.sortOrder ?? -1) + 1,
        },
      });
      await tx.dataroomEvent.create({ data: { invitationId, documentId: doc.id, kind: "upload" } });
      return true;
    });
    if (!saved) {
      await storage.remove([path]);
      return refuse("Dépôt non autorisé.", 403);
    }
    return NextResponse.json({ success: true });
  } catch {
    // Une perte de connexion peut suivre un commit réussi. Ne pas supprimer un fichier rattaché.
    const attached = await prisma.document
      .findFirst({ where: { societyId, storagePath: path }, select: { id: true } })
      .catch(() => undefined);
    if (attached === null) await storage.remove([path]);
    return attached
      ? NextResponse.json({ success: true })
      : refuse("Dépôt non confirmé. Contactez le gestionnaire.", 503);
  }
}
