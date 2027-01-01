import { storageServiceHeaders } from "@/lib/storage-headers.server";
import { NextRequest, NextResponse } from "next/server";
import { requireActiveSocietyRouteContext } from "@/lib/api-society";
import { ForbiddenError } from "@/lib/permissions";
import {
  sanitizeDocumentStorageFolder,
  validateDocumentUploadMetadata,
} from "@/lib/document-upload-security";
import { env } from "@/lib/env";
import { createTusUploadToken } from "@/lib/tus-upload-token";

export async function POST(req: NextRequest) {
  try {
    const context = await requireActiveSocietyRouteContext({ minRole: "GESTIONNAIRE", access: { module: "documents", permission: "write" } });
    if (context instanceof NextResponse) return context;

    const { filename, mimeType, fileSize, entityFolder, societyId } = await req.json() as {
      filename: string; mimeType: string; fileSize: number; entityFolder: string; societyId?: string;
    };
    if (!societyId || societyId !== context.societyId) {
      return NextResponse.json({ error: "Société active différente ou absente. Rechargez la page." }, { status: 409 });
    }

    const metadataValidation = validateDocumentUploadMetadata({ fileName: filename, fileSize, mimeType });
    if (!metadataValidation.ok) {
      return NextResponse.json({ error: metadataValidation.error }, { status: 400 });
    }
    const cleanEntityFolder = sanitizeDocumentStorageFolder(entityFolder);
    if (!cleanEntityFolder) {
      return NextResponse.json({ error: "Dossier cible invalide" }, { status: 400 });
    }

    const supabaseUrl = env.NEXT_PUBLIC_SUPABASE_URL;
    const authHeaders = storageServiceHeaders(env.SUPABASE_SERVICE_ROLE_KEY);
    if (!supabaseUrl || !authHeaders) {
      return NextResponse.json({ error: "Configuration du stockage indisponible" }, { status: 503 });
    }

    const bucket = env.SUPABASE_STORAGE_BUCKET ?? "documents";

    const timestamp = Date.now();
    const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, "_");
    const storagePath = `documents/${context.societyId}/${cleanEntityFolder}/${timestamp}_${safeName}`;

    const metadata = [
      `bucketName ${Buffer.from(bucket).toString("base64")}`,
      `objectName ${Buffer.from(storagePath).toString("base64")}`,
      `contentType ${Buffer.from(metadataValidation.mimeType).toString("base64")}`,
      `cacheControl ${Buffer.from("3600").toString("base64")}`,
    ].join(",");

    const tusRes = await fetch(`${supabaseUrl}/storage/v1/upload/resumable`, {
      method: "POST",
      redirect: "error",
      headers: {
        ...authHeaders,
        "Content-Length": "0",
        "Upload-Length": String(fileSize),
        "Tus-Resumable": "1.0.0",
        "Upload-Metadata": metadata,
        "x-upsert": "false",
      },
    });

    if (!tusRes.ok) {
      console.error("[tus-create] refus du stockage", tusRes.status);
      return NextResponse.json({ error: "Erreur de stockage (" + tusRes.status + ")" }, { status: 500 });
    }

    const location = tusRes.headers.get("Location");
    if (!location || location.includes(authHeaders.apikey)) {
      return NextResponse.json({ error: "Adresse de dépôt indisponible" }, { status: 502 });
    }
    const target = new URL(location, supabaseUrl);
    if (target.origin !== new URL(supabaseUrl).origin || target.username || target.password ||
        !target.pathname.startsWith("/storage/v1/upload/resumable/")) {
      return NextResponse.json({ error: "Adresse de dépôt invalide" }, { status: 502 });
    }
    const tusUrl = target.href;

    // Jeton exigé par tus-patch : l'URL n'est utilisable que par cet utilisateur, dans cette société.
    const tusToken = createTusUploadToken({ tusUrl, userId: context.userId, societyId: context.societyId });

    return NextResponse.json({ tusUrl, tusToken, storagePath, bucket });
  } catch (error) {
    if (error instanceof ForbiddenError) return NextResponse.json({ error: "Accès refusé" }, { status: 403 });
    console.error("[tus-create] échec de la requête");
    return NextResponse.json({ error: "Erreur serveur" }, { status: 500 });
  }
}
