import { incompatibleCategory } from "@/lib/document-classification";
import { isDocumentCategory } from "@/lib/document-categories";
import { isBankDocument } from "@/lib/bank-document";
import { NextRequest, NextResponse } from "next/server";
import { requireActiveSocietyRouteContext } from "@/lib/api-society";
import { ForbiddenError } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";
import { createAuditLog } from "@/lib/audit";
import { createClient } from "@supabase/supabase-js";
import { env } from "@/lib/env";
import {
  isAiSupportedDocumentMimeType,
  sanitizeDocumentStorageFolder,
  validateDocumentUploadMetadata, verifyDocumentMagicBytes,
} from "@/lib/document-upload-security";
import { findForeignDocumentEntity } from "@/lib/document-entity-scope";

export const maxDuration = 60;

// Ce contournement permet d’uploader des fichiers >4.5 Mo sur Vercel :
// le body est lu en streaming (ReadableStream) et transmis directement
// à Supabase sans jamais être bufferisé en mémoire par Vercel.

function getSupabase() {
  if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    return null;
  }
  return createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
}

export async function POST(req: NextRequest) {
  try {
    const context = await requireActiveSocietyRouteContext({ access: { module: "documents", permission: "write" }, minRole: "GESTIONNAIRE" });
    if (context instanceof NextResponse) return context;

    // Métadonnées dans les headers (le body = fichier brut)
    const fileName = decodeURIComponent(req.headers.get("x-filename") ?? "");
    const fileSize  = parseInt(req.headers.get("x-filesize") ?? "0", 10);
    const mimeType  = req.headers.get("content-type") ?? "application/octet-stream";
    const category  = req.headers.get("x-category") || "autre";
    if (category != null && !isDocumentCategory(category)) {
      return NextResponse.json({ error: "Catégorie inconnue" }, { status: 400 });
    }
    if (isBankDocument({ category, fileName })) {
      const admin = await requireActiveSocietyRouteContext({ access: { module: "documents", permission: "write" }, societyId: context.societyId, minRole: "ADMIN_SOCIETE" });
      if (admin instanceof NextResponse) return admin;
    }
    const entityType = req.headers.get("x-entity-type") || "";
    const buildingId = req.headers.get("x-building-id") || null;
    const lotId      = req.headers.get("x-lot-id") || null;
    const leaseId    = req.headers.get("x-lease-id") || null;
    const tenantId   = req.headers.get("x-tenant-id") || null;
    const description = req.headers.get("x-description") || null;
    const expiresAt   = req.headers.get("x-expires-at") || null;

    if (!fileName) return NextResponse.json({ error: "Nom de fichier manquant" }, { status: 400 });
    if (!req.body) return NextResponse.json({ error: "Corps de requête vide" }, { status: 400 });
    const issue = incompatibleCategory({ fileName, category });
    if (issue) return NextResponse.json({ error: issue }, { status: 400 });
    const metadataValidation = validateDocumentUploadMetadata({ fileName, fileSize, mimeType });
    if (!metadataValidation.ok) {
      return NextResponse.json({ error: metadataValidation.error }, { status: 400 });
    }

    // Les en-têtes de rattachement viennent du client : chaque entité doit
    // appartenir à la société active.
    const foreignEntity = await findForeignDocumentEntity(context.societyId, {
      buildingId,
      lotId,
      leaseId,
      tenantId,
    });
    if (foreignEntity) {
      return NextResponse.json({ error: `Rattachement refusé : ${foreignEntity} introuvable` }, { status: 404 });
    }

    const rawEntityFolder = entityType === "building" && buildingId ? "buildings/" + buildingId
      : entityType === "lot" && lotId ? "lots/" + lotId
      : entityType === "lease" && leaseId ? "leases/" + leaseId
      : entityType === "tenant" && tenantId ? "tenants/" + tenantId
      : "general";
    const entityFolder = sanitizeDocumentStorageFolder(rawEntityFolder);
    if (!entityFolder) {
      return NextResponse.json({ error: "Dossier cible invalide" }, { status: 400 });
    }

    const timestamp = Date.now();
    const safeName = fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
    const storagePath = "documents/" + context.societyId + "/" + entityFolder + "/" + timestamp + "_" + safeName;
    const bucket = env.SUPABASE_STORAGE_BUCKET ?? "documents";

    const supabase = getSupabase();
    if (!supabase) {
      return NextResponse.json({ error: "Stockage non configuré" }, { status: 500 });
    }

    const [probe, body] = req.body.tee();
    const reader = probe.getReader();
    const prefix = new Uint8Array(12);
    let used = 0;
    try {
      while (used < prefix.length) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = value.subarray(0, prefix.length - used);
        prefix.set(chunk, used);
        used += chunk.length;
      }
    } finally { void reader.cancel().catch(() => undefined); }
    if (!verifyDocumentMagicBytes(prefix.subarray(0,used), metadataValidation.mimeType)) {
      void body.cancel().catch(() => undefined);
      return NextResponse.json({error:"Signature de fichier invalide"}, {status:415});
    }
    // Upload en streaming : le body de la requête (ReadableStream) est passé
    // directement à Supabase sans jamais être bufferisé sur Vercel.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { error: uploadError } = await (supabase.storage.from(bucket) as any).upload(
      storagePath,
      body,
      { contentType: metadataValidation.mimeType, duplex: "half", upsert: false }
    );

    if (uploadError) {
      console.error("[upload-stream] supabase error", uploadError);
      return NextResponse.json({ error: "Erreur Supabase: " + uploadError.message }, { status: 500 });
    }

    const fileUrl = storagePath;

    const doc = await prisma.document.create({
      data: {
        societyId: context.societyId,
        fileName,
        fileUrl,
        fileSize,
        mimeType: metadataValidation.mimeType,
        category,
        description: description || null,
        expiresAt: expiresAt ? new Date(expiresAt) : null,
        buildingId: entityType === "building" ? buildingId : null,
        lotId: entityType === "lot" ? lotId : null,
        leaseId: entityType === "lease" ? leaseId : null,
        tenantId: entityType === "tenant" ? tenantId : null,
        storagePath,
        aiStatus: isAiSupportedDocumentMimeType(metadataValidation.mimeType) ? "pending" : null,
      },
    });

    await createAuditLog({
      societyId: context.societyId, userId: context.userId, action: "CREATE", entity: "Document", entityId: doc.id,
      details: { fileName, category, buildingId, lotId, leaseId, tenantId },
    });

    if (isAiSupportedDocumentMimeType(metadataValidation.mimeType)) {
      const baseUrl = env.AUTH_URL ?? "http://localhost:3000";
      void fetch(baseUrl + "/api/documents/" + doc.id + "/analyze", {
        method: "POST", headers: { "x-cron-secret": env.CRON_SECRET ?? "" },
      }).catch(() => null);
    }

    return NextResponse.json({ success: true, document: { id: doc.id, fileUrl } });
  } catch (error) {
    if (error instanceof ForbiddenError)
      return NextResponse.json({ error: error.message }, { status: 403 });
    console.error("[upload-stream]", error);
    return NextResponse.json({ error: "Erreur serveur: " + String(error) }, { status: 500 });
  }
}
