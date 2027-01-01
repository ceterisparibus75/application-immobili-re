import { storageServiceHeaders } from "@/lib/storage-headers.server";
import { NextRequest, NextResponse } from "next/server";
import { requireActiveSocietyRouteContext } from "@/lib/api-society";
import { isDangerousFileContent } from "@/lib/document-upload-security";
import { env } from "@/lib/env";
import { verifyTusUploadToken } from "@/lib/tus-upload-token";

export const maxDuration = 60;

function resolveSupabaseTusUrl(rawTusUrl: string, supabaseUrl: string): string | null {
  try {
    const target = new URL(rawTusUrl);
    const supabase = new URL(supabaseUrl);

    if (target.username || target.password || target.origin !== supabase.origin) return null;
    if (!target.pathname.startsWith("/storage/v1/upload/resumable/")) return null;

    return target.toString();
  } catch {
    return null;
  }
}

export async function POST(req: NextRequest) {
  try {
    // Même niveau d'accès que tus-create, dans la société active.
    const context = await requireActiveSocietyRouteContext({ minRole: "GESTIONNAIRE", access: { module: "documents", permission: "write" } });
    if (context instanceof NextResponse) return context;

    const tusUrl = req.headers.get("x-tus-url");
    const uploadOffset = req.headers.get("x-upload-offset") ?? "0";
    if (!tusUrl) return NextResponse.json({ error: "x-tus-url manquant" }, { status: 400 });
    if (!/^\d+$/.test(uploadOffset)) {
      return NextResponse.json({ error: "x-upload-offset invalide" }, { status: 400 });
    }

    const supabaseUrl = env.NEXT_PUBLIC_SUPABASE_URL;
    const authHeaders = storageServiceHeaders(env.SUPABASE_SERVICE_ROLE_KEY);
    if (!supabaseUrl || !authHeaders) {
      return NextResponse.json({ error: "Configuration du stockage indisponible" }, { status: 503 });
    }

    const safeTusUrl = resolveSupabaseTusUrl(tusUrl, supabaseUrl);
    if (!safeTusUrl) {
      return NextResponse.json({ error: "URL TUS non autorisée" }, { status: 400 });
    }

    // L'URL doit avoir été délivrée par tus-create à cet utilisateur, pour cette société.
    const tusToken = req.headers.get("x-tus-token");
    if (!verifyTusUploadToken(tusToken, { tusUrl, userId: context.userId, societyId: context.societyId })) {
      return NextResponse.json({ error: "Upload non autorisé ou expiré" }, { status: 403 });
    }

    const chunkData = await req.arrayBuffer();

    // Vérifier le contenu du premier chunk : bloquer HTML/SVG/XML
    if (uploadOffset === "0" && chunkData.byteLength > 0) {
      const headerBytes = new Uint8Array(chunkData.slice(0, 16));
      if (isDangerousFileContent(headerBytes)) {
        return NextResponse.json({ error: "Contenu dangereux détecté (HTML/SVG/XML non autorisé)" }, { status: 400 });
      }
    }

    const patchRes = await fetch(safeTusUrl, {
      method: "PATCH",
      redirect: "error",
      headers: {
        ...authHeaders,
        "Content-Type": "application/offset+octet-stream",
        "Content-Length": String(chunkData.byteLength),
        "Upload-Offset": uploadOffset,
        "Tus-Resumable": "1.0.0",
      },
      body: Buffer.from(chunkData),
    });

    if (!patchRes.ok) {
      console.error("[tus-patch] refus du stockage", patchRes.status);
      return NextResponse.json({ error: "Erreur de stockage (" + patchRes.status + ")" }, { status: 500 });
    }

    const newOffset = patchRes.headers.get("Upload-Offset");
    if (newOffset !== String(Number(uploadOffset) + chunkData.byteLength)) {
      return NextResponse.json({ error: "Position de dépôt invalide" }, { status: 502 });
    }
    return NextResponse.json({ offset: newOffset });
  } catch {
    console.error("[tus-patch] échec de la requête");
    return NextResponse.json({ error: "Erreur serveur" }, { status: 500 });
  }
}
