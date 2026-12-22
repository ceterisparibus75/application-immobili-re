import { encodeFolders } from "./document-folders";
import { createHash, randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { env } from "@/lib/env";
import { prisma } from "@/lib/prisma";
import { validateDocumentUploadMetadata, verifyDocumentMagicBytes } from "@/lib/document-upload-security";
import { isSafeStoragePath } from "@/lib/storage-paths";
import { documentFileHref } from "@/lib/document-current-version";

export type StagedOriginal = { relativePath?: string; fileName: string; storagePath: string };

export async function archiveChargeOriginal(
  societyId: string, userId: string, original: StagedOriginal, fingerprint: string
) {
  const { storagePath: temp, fileName } = original;
  const root = `temp/${userId}/`;
  if (!isSafeStoragePath(temp) || !temp.startsWith(root) || !/^\d+_charge-[a-f0-9-]{36}\.pdf$/.test(temp.slice(root.length))) {
    throw Error("Dépôt temporaire invalide");
  }
  if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) throw Error("Stockage indisponible");
  const bucket = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY)
    .storage.from(env.SUPABASE_STORAGE_BUCKET ?? "documents");
  async function remove(path: string) {
    try {
      const { error } = await bucket.remove([path]);
      if (error) console.error("[charge-original] Nettoyage à reprendre", path);
    } catch { console.error("[charge-original] Stockage indisponible", path); }
  }
  try {
    const { data, error } = await bucket.download(temp);
    if (error || !data || data.size > 20 * 1024 * 1024) throw Error("Original indisponible");
    const mimeType = "application/pdf";
    const folder = encodeFolders(original.relativePath ?? fileName);
    const storagePath = [`documents/${societyId}/charges`, folder, randomUUID() + ".pdf"].filter(Boolean).join("/");
    const check = validateDocumentUploadMetadata({ fileName, fileSize: data.size, mimeType, societyId, storagePath });
    if (!check.ok) throw Error(check.error);
    const bytes = Buffer.from(await data.arrayBuffer());
    if (!verifyDocumentMagicBytes(bytes, mimeType) || createHash("sha256").update(bytes).digest("hex") !== fingerprint) {
      throw Error("Original différent du fichier vérifié");
    }
    const uploaded = await bucket.upload(storagePath, bytes, { contentType: mimeType, upsert: false })
      .catch(async err => {
        await remove(storagePath);
        throw err;
      });
    if (uploaded.error) {
      // Un UUID neuf est attribué à chaque tentative. Ne pas supprimer en cas de conflit explicite.
      if (!/duplicate|already exists/i.test(uploaded.error.message)) await remove(storagePath);
      throw Error("Échec du dépôt");
    }
    return {
      fields: { fileName, fileSize: data.size, mimeType, storagePath, fileUrl: documentFileHref({ storagePath, fileUrl: "" }) },
      async discardIfUnlinked() {
        // Une réponse perdue après COMMIT ne doit jamais effacer l'original.
        const linked = await prisma.document.findFirst({ where: { societyId, storagePath }, select: { id: true } });
        if (!linked) await remove(storagePath);
      },
    };
  } finally {
    await remove(temp);
  }
}
