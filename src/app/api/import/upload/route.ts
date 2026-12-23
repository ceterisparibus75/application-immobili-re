import { NextRequest, NextResponse } from "next/server";
import { requireActiveSocietyRouteContext } from "@/lib/api-society";
import { createClient } from "@supabase/supabase-js";
import { env } from "@/lib/env";

export const maxDuration = 120;

// Upload en chunks : le client découpe le fichier en morceaux <3 Mo pour rester
// sous la limite Vercel de 4.5 Mo. Chaque chunk est envoyé en base64 dans un JSON.
// Le dernier chunk déclenche l'assemblage côté Supabase.

// Bornes : 40 morceaux de 2,5 Mo au plus (100 Mo), identifiant d'upload
// alphanumérique (il entre dans un chemin de stockage).
const MAX_TOTAL_CHUNKS = 40;
const MAX_CHUNK_BASE64_LENGTH = 4 * 1024 * 1024;
const UPLOAD_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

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

    const body = (await req.json()) as {
      fileName: string;
      chunkIndex: number;
      totalChunks: number;
      data: string; // base64
      uploadId: string;
    };

    const { fileName, chunkIndex, totalChunks, data, uploadId } = body;
    if (!data || !uploadId || typeof data !== "string" || typeof fileName !== "string" || !fileName) {
      return NextResponse.json({ error: "Données manquantes" }, { status: 400 });
    }
    if (typeof uploadId !== "string" || !UPLOAD_ID_PATTERN.test(uploadId)) {
      return NextResponse.json({ error: "Identifiant d'envoi invalide" }, { status: 400 });
    }
    if (
      !Number.isInteger(totalChunks) ||
      totalChunks < 1 ||
      totalChunks > MAX_TOTAL_CHUNKS ||
      !Number.isInteger(chunkIndex) ||
      chunkIndex < 0 ||
      chunkIndex >= totalChunks
    ) {
      return NextResponse.json({ error: "Découpage du fichier invalide" }, { status: 400 });
    }
    if (data.length > MAX_CHUNK_BASE64_LENGTH) {
      return NextResponse.json({ error: "Morceau de fichier trop volumineux" }, { status: 413 });
    }

    const bucket = env.SUPABASE_STORAGE_BUCKET ?? "documents";
    const supabase = getSupabase();
    if (!supabase) {
      return NextResponse.json({ error: "Stockage non configuré" }, { status: 503 });
    }

    if (totalChunks === 1) {
      // Fichier en un seul morceau (< 3 Mo)
      const buffer = Buffer.from(data, "base64");
      const safeName = fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
      const storagePath = `temp/${context.societyId}/import/${uploadId}_${safeName}`;

      const { error: upErr } = await supabase.storage
        .from(bucket)
        .upload(storagePath, buffer, { contentType: "application/pdf", upsert: false });

      if (upErr) {
        console.error("[import/upload] single upload error", upErr);
        return NextResponse.json({ error: upErr.message }, { status: 500 });
      }

      return NextResponse.json({ storagePath, complete: true });
    }

    // Multi-chunk : stocker chaque morceau séparément
    const chunkPath = `temp/${context.societyId}/import/${uploadId}_chunk_${chunkIndex}`;
    const buffer = Buffer.from(data, "base64");

    const { error: upErr } = await supabase.storage
      .from(bucket)
      .upload(chunkPath, buffer, { contentType: "application/pdf", upsert: false });

    if (upErr) {
      console.error("[import/upload] chunk upload error", upErr);
      return NextResponse.json({ error: upErr.message }, { status: 500 });
    }

    // Si c'est le dernier chunk, assembler tous les morceaux
    if (chunkIndex === totalChunks - 1) {
      const chunks: Buffer[] = [];
      for (let i = 0; i < totalChunks; i++) {
        const cPath = `temp/${context.societyId}/import/${uploadId}_chunk_${i}`;
        const { data: cData, error: dlErr } = await supabase.storage.from(bucket).download(cPath);
        if (dlErr || !cData) {
          console.error("[import/upload] chunk download error", i, dlErr);
          return NextResponse.json({ error: `Erreur assemblage chunk ${i}` }, { status: 500 });
        }
        chunks.push(Buffer.from(await cData.arrayBuffer()));
      }

      const fullBuffer = Buffer.concat(chunks);
      const safeName = fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
      const storagePath = `temp/${context.societyId}/import/${uploadId}_${safeName}`;

      const { error: finalErr } = await supabase.storage
        .from(bucket)
        .upload(storagePath, fullBuffer, { contentType: "application/pdf", upsert: false });

      if (finalErr) {
        console.error("[import/upload] final upload error", finalErr);
        return NextResponse.json({ error: finalErr.message }, { status: 500 });
      }

      // Supprimer les chunks temporaires
      const chunkPaths = Array.from({ length: totalChunks }, (_, i) =>
        `temp/${context.societyId}/import/${uploadId}_chunk_${i}`
      );
      void supabase.storage.from(bucket).remove(chunkPaths).catch(() => null);

      return NextResponse.json({ storagePath, complete: true });
    }

    return NextResponse.json({ complete: false, chunkIndex });
  } catch (error) {
    console.error("[import/upload]", error);
    return NextResponse.json({ error: "Erreur serveur" }, { status: 500 });
  }
}
