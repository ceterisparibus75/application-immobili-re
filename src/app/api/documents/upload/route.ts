import { incompatibleCategory } from "@/lib/document-classification";
import { isDocumentCategory } from "@/lib/document-categories";
import { isBankDocument } from "@/lib/bank-document";
import { importFingerprint } from "@/lib/import-fingerprint";
import { NextRequest, NextResponse } from "next/server";
import { requireActiveSocietyRouteContext } from "@/lib/api-society";
import { prisma } from "@/lib/prisma";
import { createAuditLog } from "@/lib/audit";
import { createClient } from "@supabase/supabase-js";
import { env } from "@/lib/env";
import {
  isAiSupportedDocumentMimeType,
  validateDocumentUploadMetadata,
  verifyDocumentMagicBytes,
} from "@/lib/document-upload-security";
import { resolveDocumentLeaseAssociation } from "@/lib/document-lease-association";
import { findForeignDocumentEntity } from "@/lib/document-entity-scope";

export const maxDuration = 60;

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

    const formData = await req.formData();
    if (formData.getAll("societyId").length !== 1 || formData.get("societyId") !== context.societyId) return NextResponse.json({error:"La société active a changé. Rechargez la page."},{status:409});
    const file = formData.get("file") as File | null;
    const category = formData.get("category") as string | null;
    if (category != null && !isDocumentCategory(category)) {
      return NextResponse.json({ error: "Catégorie inconnue" }, { status: 400 });
    }
    if (isBankDocument({ category, fileName: file?.name })) {
      const admin = await requireActiveSocietyRouteContext({ access: { module: "documents", permission: "write" }, societyId: context.societyId, minRole: "ADMIN_SOCIETE" });
      if (admin instanceof NextResponse) return admin;
    }
    const description = formData.get("description") as string | null;
    const expiresAt = formData.get("expiresAt") as string | null;
    const buildingId = formData.get("buildingId") as string | null;
    const lotId = formData.get("lotId") as string | null;
    const leaseId = formData.get("leaseId") as string | null;
    const tenantId = formData.get("tenantId") as string | null;

    if (!file) {
      return NextResponse.json({ error: "Aucun fichier fourni" }, { status: 400 });
    }
    const issue = incompatibleCategory({ fileName: file.name, category });
    if (issue) return NextResponse.json({ error: issue }, { status: 400 });
    const metadataValidation = validateDocumentUploadMetadata({
      fileName: file.name,
      fileSize: file.size,
      mimeType: file.type,
    });
    if (!metadataValidation.ok) {
      return NextResponse.json({ error: metadataValidation.error }, { status: 400 });
    }

    // Vérification magic bytes (anti-spoofing MIME)
    const headerBytes = new Uint8Array(await file.slice(0, 16).arrayBuffer());
    if (!verifyDocumentMagicBytes(headerBytes, metadataValidation.mimeType)) {
      return NextResponse.json(
        { error: "Le contenu du fichier ne correspond pas au type déclaré" },
        { status: 400 }
      );
    }

    // Chaque entité de rattachement doit appartenir à la société active.
    const foreignEntity = await findForeignDocumentEntity(context.societyId, {
      buildingId,
      lotId,
      leaseId,
      tenantId,
    });
    if (foreignEntity) {
      return NextResponse.json({ error: `Rattachement refusé : ${foreignEntity} introuvable` }, { status: 404 });
    }

    const entityFolder = buildingId
      ? `buildings/${buildingId}`
      : lotId
        ? `lots/${lotId}`
        : leaseId
          ? `leases/${leaseId}`
          : tenantId
            ? `tenants/${tenantId}`
            : "general";

    const timestamp = Date.now();
    const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
    const resolvedStoragePath = `documents/${context.societyId}/${entityFolder}/${timestamp}_${safeName}`;

    const fileBuffer = Buffer.from(await file.arrayBuffer());

    const supabase = getSupabase();
    if (!supabase) {
      return NextResponse.json({ error: "Stockage non configuré" }, { status: 500 });
    }
    const fingerprint = await importFingerprint(context.societyId, fileBuffer);
    const { error: uploadError } = await supabase.storage
      .from(env.SUPABASE_STORAGE_BUCKET ?? "documents")
      .upload(resolvedStoragePath, fileBuffer, { contentType: metadataValidation.mimeType, upsert: false });

    if (uploadError) {
      console.error("[documents/upload] upload error", uploadError);
      return NextResponse.json({ error: "Erreur lors de l upload" }, { status: 500 });
    }

    const fileUrl = resolvedStoragePath;

    const association = await resolveDocumentLeaseAssociation({
      societyId: context.societyId,
      category,
      mimeType: metadataValidation.mimeType,
      buildingId,
      lotId,
      leaseId,
      tenantId,
    });

    const doc = await prisma.document.create({
      data: {
        societyId: context.societyId,
        fileName: file.name,
        fileUrl,
        fileSize: file.size,
        mimeType: metadataValidation.mimeType,
        category: category ?? "autre",
        description: description || null,
        expiresAt: expiresAt ? new Date(expiresAt) : null,
        buildingId: association.buildingId,
        lotId: association.lotId,
        leaseId: association.leaseId,
        tenantId: association.tenantId,
        storagePath: resolvedStoragePath,
        aiStatus: isAiSupportedDocumentMimeType(metadataValidation.mimeType) ? "pending" : null,
      },
    });

    if (association.shouldSyncLeasePdf && association.leaseId) {
      await prisma.lease.update({
        where: { id: association.leaseId },
        data: { leaseFileUrl: fileUrl, leaseFileStoragePath: resolvedStoragePath },
      });
    }

    await createAuditLog({
      societyId: context.societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "Document",
      entityId: doc.id,
      details: {
        ...fingerprint,
        fileName: file.name,
        category,
        buildingId: association.buildingId,
        lotId: association.lotId,
        leaseId: association.leaseId,
        tenantId: association.tenantId,
      },
    });

    // Déclencher l analyse IA en arrière-plan pour les types supportés
    if (isAiSupportedDocumentMimeType(metadataValidation.mimeType)) {
      const baseUrl = env.AUTH_URL ?? "http://localhost:3000";
      void fetch(`${baseUrl}/api/documents/${doc.id}/analyze`, {
        method: "POST",
        headers: { "x-cron-secret": env.CRON_SECRET ?? "" },
      }).catch(() => null);
    }

    return NextResponse.json({ success: true, duplicateDetected: fingerprint.duplicateDetected, document: { id: doc.id, fileUrl } });
  } catch (error) {
    console.error("[documents/upload]", error);
    return NextResponse.json({ error: "Erreur serveur" }, { status: 500 });
  }
}
