import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requirePortalAuth } from "@/lib/portal-auth";
import { resolvePortalTenant } from "@/lib/portal-tenant";
import { createClient } from "@supabase/supabase-js";
import { env } from "@/lib/env";
import {
  validateDocumentUploadMetadata,
  verifyDocumentMagicBytes,
} from "@/lib/document-upload-security";
import { reportError } from "@/lib/non-blocking-log";
import {
  insuranceStoragePrefix,
  isTenantInsurancePath,
  parseInsuranceExpiry,
} from "@/lib/tenant-insurance";

/**
 * Dépôt de l'attestation d'assurance par le locataire (A168 à A171, 17/12/2026).
 *
 * - La date d'échéance (`expiresAt`, AAAA-MM-JJ) est obligatoire : elle alimente les
 *   relances (`/api/cron/insurance-reminder`) et remplace toujours celle de
 *   l'attestation précédente.
 * - Aucun lien signé n'est enregistré (il expirait au bout de 24 heures) : la
 *   consultation passe par `/api/portal/insurance-file`.
 * - Remplacement : l'ancien chemin est lu sous verrou de la ligne du locataire
 *   (`SELECT … FOR UPDATE`) et l'ancien fichier supprimé seulement APRÈS
 *   l'enregistrement de la nouvelle attestation ; si l'enregistrement échoue, le
 *   nouveau fichier est retiré et l'ancien conservé.
 */
export async function POST(req: NextRequest) {
  try {
    if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
      return NextResponse.json({ error: "Stockage non configuré" }, { status: 500 });
    }
    const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
    const bucket = supabase.storage.from(env.SUPABASE_STORAGE_BUCKET ?? "documents");
    const session = await requirePortalAuth();

    const formData = await req.formData();
    const file = formData.get("file") as File | null;

    if (!file) {
      return NextResponse.json({ error: "Aucun fichier fourni" }, { status: 400 });
    }

    if (file.size > 10 * 1024 * 1024) {
      return NextResponse.json({ error: "Fichier trop volumineux (max 10 Mo)" }, { status: 400 });
    }

    const metadataValidation = validateDocumentUploadMetadata({
      fileName: file.name,
      fileSize: file.size,
      mimeType: file.type,
    });
    if (!metadataValidation.ok || metadataValidation.mimeType !== "application/pdf") {
      return NextResponse.json({ error: "Seuls les fichiers PDF sont acceptés" }, { status: 400 });
    }

    const headerBytes = new Uint8Array(await file.slice(0, 16).arrayBuffer());
    if (!verifyDocumentMagicBytes(headerBytes, metadataValidation.mimeType)) {
      return NextResponse.json({ error: "Le contenu du fichier ne correspond pas au type PDF" }, { status: 400 });
    }

    const expiry = parseInsuranceExpiry(formData.get("expiresAt"));
    if (!expiry.ok) {
      return NextResponse.json({ error: expiry.error }, { status: 400 });
    }

    // Locataire de la session (tenantId du JWT) : actif, non supprimé, accès portail
    // non révoqué et email de session toujours habilité — jamais de recherche par email.
    const portal = await resolvePortalTenant(session);
    const tenant = portal ? { id: portal.tenantId, societyId: portal.societyId } : null;
    if (!tenant) {
      return NextResponse.json({ error: "Locataire introuvable" }, { status: 404 });
    }

    const fileBuffer = Buffer.from(await file.arrayBuffer());
    const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
    const storagePath = `${insuranceStoragePrefix(tenant.id)}${Date.now()}_${safeName}`;

    const { error: uploadError } = await bucket.upload(storagePath, fileBuffer, {
      contentType: "application/pdf",
      upsert: false,
    });

    if (uploadError) {
      console.error("[upload-insurance] upload error", uploadError);
      return NextResponse.json({ error: "Erreur lors de l'upload" }, { status: 500 });
    }

    let previousPath: string | null;
    try {
      previousPath = await prisma.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<Array<{ insuranceStoragePath: string | null }>>`
          SELECT "insuranceStoragePath" FROM "Tenant" WHERE "id" = ${tenant.id} AND "societyId" = ${tenant.societyId} FOR UPDATE`;
        if (rows.length === 0) throw new Error("Locataire introuvable");
        await tx.tenant.update({
          where: { id: tenant.id, societyId: tenant.societyId },
          data: {
            insuranceFileUrl: null,
            insuranceStoragePath: storagePath,
            insuranceUploadedAt: new Date(),
            insuranceExpiresAt: expiry.date,
            insuranceReminderSentAt: null,
          },
        });
        return rows[0].insuranceStoragePath;
      });
    } catch (error) {
      reportError("portal/upload-insurance.save", error, { tenantId: tenant.id });
      // Rien n'a été enregistré : le nouveau fichier ne doit pas rester orphelin.
      await bucket.remove([storagePath]).catch(() => undefined);
      return NextResponse.json(
        { error: "L'attestation n'a pas pu être enregistrée. Réessayez dans quelques instants." },
        { status: 500 }
      );
    }

    // Après l'enregistrement seulement : ancien fichier du même locataire.
    if (previousPath && previousPath !== storagePath && isTenantInsurancePath(previousPath, tenant.id)) {
      const { error: removeError } = await bucket.remove([previousPath]);
      if (removeError) {
        reportError("portal/upload-insurance.remove-previous", removeError, { tenantId: tenant.id });
      }
    }

    return NextResponse.json({ success: true, expiresAt: expiry.date.toISOString() });
  } catch (error) {
    console.error("[upload-insurance]", error);
    return NextResponse.json({ error: "Accès non autorisé" }, { status: 401 });
  }
}
