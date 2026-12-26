import { incompatibleCategory } from "@/lib/document-classification";
import { leaseFileReference } from "@/lib/lease-file-reference";
import { isDocumentCategory } from "@/lib/document-categories";
import { isBankDocument } from "@/lib/bank-document";
import { importFingerprint } from "@/lib/import-fingerprint";
import { NextRequest, NextResponse } from "next/server";
import { requireActiveSocietyRouteContext } from "@/lib/api-society";
import { ForbiddenError } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";
import { createAuditLog } from "@/lib/audit";
import { createClient } from "@supabase/supabase-js";
import { env } from "@/lib/env";
import {
  isAiSupportedDocumentMimeType,
  validateDocumentUploadMetadata,
} from "@/lib/document-upload-security";
import { resolveDocumentLeaseAssociation } from "@/lib/document-lease-association";
import { findForeignDocumentEntity } from "@/lib/document-entity-scope";
import { extractAndStoreFullText } from "@/lib/document-fulltext";
import { runAfterResponse } from "@/lib/after-response";

export async function POST(req: NextRequest) {
  try {
    const context = await requireActiveSocietyRouteContext({ access: { module: "documents", permission: "write" }, minRole: "GESTIONNAIRE" });
    if (context instanceof NextResponse) return context;

    const body = await req.json() as {
      fileName: string;
      fileSize: number;
      mimeType: string;
      storagePath: string;
      category?: string;
      description?: string;
      expiresAt?: string;
      buildingId?: string;
      lotId?: string;
      leaseId?: string;
      tenantId?: string;
      syncLeasePdf?: boolean;
    };

    const { fileName, fileSize, mimeType, storagePath, category, description, expiresAt,
      buildingId, lotId, leaseId, tenantId, syncLeasePdf } = body;
    if (category != null && !isDocumentCategory(category)) {
      return NextResponse.json({ error: "Catégorie inconnue" }, { status: 400 });
    }
    if (isBankDocument({ category, fileName, storagePath })) {
      const admin = await requireActiveSocietyRouteContext({ access: { module: "documents", permission: "write" }, societyId: context.societyId, minRole: "ADMIN_SOCIETE" });
      if (admin instanceof NextResponse) return admin;
    }

    if (!fileName || !storagePath) {
      return NextResponse.json({ error: "Données manquantes" }, { status: 400 });
    }
    const issue = incompatibleCategory({ fileName, category });
    if (issue) return NextResponse.json({ error: issue }, { status: 400 });
    const metadataValidation = validateDocumentUploadMetadata({
      fileName,
      fileSize,
      mimeType,
      storagePath,
      societyId: context.societyId,
    });
    if (!metadataValidation.ok) {
      return NextResponse.json({ error: metadataValidation.error }, { status: 400 });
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

    const fileUrl = storagePath;
    const supabaseUrl = env.NEXT_PUBLIC_SUPABASE_URL;
    const supabaseKey = env.SUPABASE_SERVICE_ROLE_KEY;
    if (!supabaseUrl || !supabaseKey) return NextResponse.json({ error: "Stockage indisponible" }, { status: 503 });
    let fingerprint;
    {
      const supabase = createClient(supabaseUrl, supabaseKey);
      const bucket = env.SUPABASE_STORAGE_BUCKET ?? "documents";
      const store = supabase.storage.from(bucket);
      const blob = await store.download(storagePath);
      if (blob.error || !blob.data || blob.data.size !== fileSize)
        return NextResponse.json({ error: "Dépôt incomplet" }, { status: 409 });
      fingerprint = await importFingerprint(context.societyId, Buffer.from(await blob.data.arrayBuffer()));
    }

    const association = await resolveDocumentLeaseAssociation({
      societyId: context.societyId,
      category,
      mimeType: metadataValidation.mimeType,
      buildingId,
      lotId,
      leaseId,
      tenantId,
      syncLeasePdf,
    });

    const doc = await prisma.document.create({
      data: {
        societyId: context.societyId,
        fileName,
        fileUrl,
        fileSize,
        mimeType: metadataValidation.mimeType,
        category: category ?? "autre",
        description: description || null,
        expiresAt: expiresAt ? new Date(expiresAt) : null,
        buildingId: association.buildingId,
        lotId: association.lotId,
        leaseId: association.leaseId,
        tenantId: association.tenantId,
        storagePath,
        aiStatus: isAiSupportedDocumentMimeType(metadataValidation.mimeType) ? "pending" : null,
      },
    });

    if (association.shouldSyncLeasePdf && association.leaseId) {
      await prisma.lease.update({
        where: { id: association.leaseId },
        data: { leaseFileUrl: fileUrl, leaseFileStoragePath: storagePath },
      });
    }

    await createAuditLog({
      societyId: context.societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "Document",
      entityId: doc.id,
      details: { ...fingerprint, fileName, category, buildingId: association.buildingId, lotId: association.lotId, leaseId: association.leaseId, tenantId: association.tenantId },
    });

    // Déclencher l'analyse IA en arrière-plan
    if (isAiSupportedDocumentMimeType(metadataValidation.mimeType)) {
      const baseUrl = env.AUTH_URL ?? "http://localhost:3000";
      void fetch(`${baseUrl}/api/documents/${doc.id}/analyze`, {
        method: "POST",
        headers: { "x-cron-secret": env.CRON_SECRET ?? "" },
      }).catch(() => null);
    }

    // Extraction plein texte PDF après la réponse : `runAfterResponse` (after() de
    // Next) prolonge la fonction jusqu'à la fin de l'analyse ; une promesse lancée
    // sans attente pouvait être gelée sur Vercel avec le worker en cours.
    if (metadataValidation.mimeType === "application/pdf") {
      runAfterResponse("documents/register.fulltext", () => extractAndStoreFullText(doc.id, storagePath));
    }

    const leaseFileUrl = syncLeasePdf === true && association.shouldSyncLeasePdf && association.leaseId
      ? leaseFileReference("lease", association.leaseId, context.societyId, storagePath)
      : undefined;
    return NextResponse.json({
      success: true,
      duplicateDetected: fingerprint.duplicateDetected,
      document: { id: doc.id, fileUrl: leaseFileUrl || fileUrl },
      leaseFileUrl,
    });
  } catch (error) {
    if (error instanceof ForbiddenError)
      return NextResponse.json({ error: error.message }, { status: 403 });
    console.error("[documents/register]", error);
    return NextResponse.json({ error: "Erreur serveur" }, { status: 500 });
  }
}