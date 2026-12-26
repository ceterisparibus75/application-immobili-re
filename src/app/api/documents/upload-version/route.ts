import { isBankDocument, bankRelations } from "@/lib/bank-document";
import { verifyDocumentMagicBytes } from "@/lib/document-upload-security";
import { NextRequest, NextResponse } from "next/server";
import { requireActiveSocietyRouteContext } from "@/lib/api-society";
import { ForbiddenError } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";
import { createAuditLog } from "@/lib/audit";
import { createClient } from "@supabase/supabase-js";
import { env } from "@/lib/env";
import { isAiSupportedDocumentMimeType, validateDocumentUploadMetadata } from "@/lib/document-upload-security";
import { scheduleDocumentAiReading } from "@/lib/document-ai-trigger";
import { extractAndStoreFullText } from "@/lib/document-fulltext";
import { runAfterResponse } from "@/lib/after-response";

/** Le document parent a disparu (supprimé) entre la lecture et le verrou. */
class ParentDocumentGoneError extends Error {}

/**
 * Dépôt d'une nouvelle version d'un document. Le numéro de version est calculé
 * et la ligne créée dans une même transaction, après verrouillage de la ligne
 * du document parent (`SELECT … FOR UPDATE`) : deux dépôts simultanés sont
 * sérialisés et obtiennent V2 puis V3 (audit A67, 15/12/2026).
 *
 * Analyse automatique (décision du 16/12/2026) : la version d'un format lisible
 * par l'IA est créée « pending » et sa lecture lancée en arrière-plan, par le
 * même circuit que le premier dépôt (`scheduleDocumentAiReading`).
 */
export async function POST(req: NextRequest) {
  try {
    const context = await requireActiveSocietyRouteContext({ access: { module: "documents", permission: "write" }, minRole: "GESTIONNAIRE" });
    if (context instanceof NextResponse) return context;

    const formData = await req.formData();
    const file = formData.get("file") as File | null;
    const parentDocumentId = formData.get("parentDocumentId") as string | null;

    if (!file || !parentDocumentId) {
      return NextResponse.json({ error: "Données manquantes" }, { status: 400 });
    }

    const parent = await prisma.document.findFirst({
      where: { id: parentDocumentId, societyId: context.societyId, deletedAt: null, versionOf: null },
      include: bankRelations,
    });
    if (!parent) return NextResponse.json({ error: "Document parent introuvable" }, { status: 404 });

    if (isBankDocument(parent) || isBankDocument({ fileName: file.name })) {
      const admin = await requireActiveSocietyRouteContext({ access: { module: "documents", permission: "write" }, societyId: context.societyId, minRole: "ADMIN_SOCIETE" });
      if (admin instanceof NextResponse) return admin;
    }
    const meta = validateDocumentUploadMetadata({
      fileName: file.name,
      fileSize: file.size,
      mimeType: file.type,
      storagePath: "",
      societyId: context.societyId,
    });
    if (!meta.ok) return NextResponse.json({ error: meta.error }, { status: 400 });

    const supabaseUrl = env.NEXT_PUBLIC_SUPABASE_URL;
    const supabaseKey = env.SUPABASE_SERVICE_ROLE_KEY;
    if (!supabaseUrl || !supabaseKey) {
      return NextResponse.json({ error: "Stockage non configuré" }, { status: 503 });
    }

    const supabase = createClient(supabaseUrl, supabaseKey);
    const bucket = env.SUPABASE_STORAGE_BUCKET ?? "documents";
    const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
    const storagePath = `documents/${context.societyId}/versions/${Date.now()}_${safeName}`;

    const bytes = await file.arrayBuffer();
    if (!verifyDocumentMagicBytes(new Uint8Array(bytes), meta.mimeType)) return NextResponse.json({error:"Signature de fichier invalide"}, {status:415});
    const { error: uploadError } = await supabase.storage.from(bucket).upload(storagePath, bytes, { contentType: file.type });
    if (uploadError) return NextResponse.json({ error: "Erreur upload" }, { status: 500 });

    const fileUrl = storagePath;

    const aiReading = isAiSupportedDocumentMimeType(meta.mimeType);
    let version: { id: string; versionNumber: number };
    try {
      version = await prisma.$transaction(async (tx) => {
        // Verrou de ligne sur le parent : un second dépôt attend la fin du premier.
        const locked = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id" FROM "Document"
          WHERE "id" = ${parentDocumentId} AND "societyId" = ${context.societyId} AND "deletedAt" IS NULL
          FOR UPDATE`;
        if (locked.length === 0) throw new ParentDocumentGoneError();

        const latest = await tx.document.aggregate({
          where: { versionOf: parentDocumentId },
          _max: { versionNumber: true },
        });
        const nextVersion = Math.max(latest._max.versionNumber ?? 0, parent.versionNumber) + 1;

        return tx.document.create({
          data: {
            societyId: context.societyId,
            versionOf: parentDocumentId,
            versionNumber: nextVersion,
            fileName: file.name,
            fileUrl,
            storagePath,
            fileSize: file.size,
            mimeType: meta.mimeType,
            category: parent.category ?? "autre",
            description: parent.description,
            buildingId: parent.buildingId,
            lotId: parent.lotId,
            leaseId: parent.leaseId,
            tenantId: parent.tenantId,
            aiStatus: aiReading ? "pending" : null,
          },
          select: { id: true, versionNumber: true },
        });
      });
    } catch (error) {
      // Fichier déposé mais version non créée : on le retire du stockage.
      await supabase.storage.from(bucket).remove([storagePath]).catch(() => undefined);
      if (error instanceof ParentDocumentGoneError) {
        return NextResponse.json({ error: "Document parent introuvable" }, { status: 404 });
      }
      // Index unique (parent, numéro de version) : filet de sécurité si le verrou manquait.
      if ((error as { code?: string } | null)?.code === "P2002") {
        return NextResponse.json(
          { error: "Une autre version de ce document vient d'être déposée. Réessayez." },
          { status: 409 }
        );
      }
      throw error;
    }
    const nextVersion = version.versionNumber;

    await createAuditLog({
      societyId: context.societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "Document",
      entityId: version.id,
      details: { type: "version", parentId: parentDocumentId, versionNumber: nextVersion, fileName: file.name },
    });

    if (aiReading) scheduleDocumentAiReading(version.id, "documents/upload-version.analyze");
    // Texte de la version pour la recherche dans le contenu (décision « Extraire
    // chaque version » du 17/12/2026), comme au premier dépôt : PDF seulement.
    if (meta.mimeType === "application/pdf") {
      runAfterResponse("documents/upload-version.fulltext", () => extractAndStoreFullText(version.id, storagePath));
    }

    return NextResponse.json({
      success: true,
      version: { id: version.id, versionNumber: nextVersion, aiStatus: aiReading ? "pending" : null },
    });
  } catch (error) {
    if (error instanceof ForbiddenError) return NextResponse.json({ error: error.message }, { status: 403 });
    console.error("[documents/upload-version]", error);
    return NextResponse.json({ error: "Erreur serveur" }, { status: 500 });
  }
}
