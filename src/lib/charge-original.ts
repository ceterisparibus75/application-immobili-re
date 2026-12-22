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
  societyId: string, userId: string, original: StagedOriginal, fingerprint: string, syndicBuilding?:string
) {
  const { storagePath: temp, fileName } = original;
  const root = `temp/${userId}/`;
  const expected=syndicBuilding?/^\d+_syndic-[a-f0-9-]{36}\.(pdf|jpg|png)$/:/^\d+_charge-[a-f0-9-]{36}\.pdf$/;
  if (!isSafeStoragePath(temp) || !temp.startsWith(root) || !expected.test(temp.slice(root.length))) {
    throw Error("Dépôt temporaire invalide");
  }
  const {bucket,remove}=originalStorage();
  try {
    const { data, error } = await bucket.download(temp);
    if (error || !data || data.size > 20 * 1024 * 1024) throw Error("Original indisponible");
    const ext=temp.split(".").pop()!;
    return await persistOriginal(societyId,fileName,data,ext,fingerprint,original.relativePath,syndicBuilding);
  } finally {
    await remove(temp);
  }
}

function originalStorage(){
  if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) throw Error("Stockage indisponible");
  const bucket = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY)
    .storage.from(env.SUPABASE_STORAGE_BUCKET ?? "documents");
  async function remove(path: string) {
    try {
      const { error } = await bucket.remove([path]);
      if (error) console.error("[charge-original] Nettoyage à reprendre", path);
    } catch { console.error("[charge-original] Stockage indisponible", path); }
  }
  return {bucket,remove};
}

export function archiveSyndicPdf(societyId:string,buildingId:string,fileName:string,data:Blob,digest:string){
  if (!buildingId || data.size>20*1024*1024 || !/^[^/\\]+\.pdf$/i.test(fileName)) throw Error("PDF invalide");
  return persistOriginal(societyId,fileName,data,"pdf",digest,"Syndic/"+fileName,buildingId);
}

async function persistOriginal(societyId:string,fileName:string,data:Blob,ext:string,fingerprint:string,relativePath?:string,syndicBuilding?:string){
    const {bucket,remove}=originalStorage();
    const mimeType = ext==="jpg"?"image/jpeg":ext==="png"?"image/png":"application/pdf";
    const folder = encodeFolders(relativePath ?? fileName);
    const base=syndicBuilding?`documents/${societyId}/buildings/${syndicBuilding}`:`documents/${societyId}/charges`;
    const storagePath = [base, folder, randomUUID() + "."+ext].filter(Boolean).join("/");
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
}
