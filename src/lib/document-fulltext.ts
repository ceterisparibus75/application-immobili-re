/**
 * Extraction du texte d'un PDF déposé (recherche dans le contenu de la GED).
 * Traitement local (`pdf-parse`) : ce n'est PAS une lecture IA — aucun appel à un
 * modèle, aucun quota de lectures IA consommé (`consumeAiQuota` n'est pas appelé).
 *
 * Utilisée au dépôt (`/api/documents/register`, `/api/documents/upload-version`,
 * en arrière-plan) et par la reprise de nuit de l'existant
 * (`/api/cron/extract-document-text`, `src/lib/document-text-backfill.ts`).
 */
import { createClient } from "@supabase/supabase-js";
import { env } from "@/lib/env";
import { prisma } from "@/lib/prisma";

/** Longueur maximale conservée (caractères). */
export const DOCUMENT_FULLTEXT_MAX_LENGTH = 100_000;

export type DocumentFileDownload =
  | { ok: true; buffer: Buffer }
  | { ok: false; reason: "not-configured" | "download-failed" };

/** Télécharge un fichier du stockage (clé de service). */
export async function downloadDocumentFile(storagePath: string): Promise<DocumentFileDownload> {
  const supabaseUrl = env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !supabaseKey) return { ok: false, reason: "not-configured" };
  try {
    const supabase = createClient(supabaseUrl, supabaseKey);
    const bucket = env.SUPABASE_STORAGE_BUCKET ?? "documents";
    const { data, error } = await supabase.storage.from(bucket).download(storagePath);
    if (error || !data) return { ok: false, reason: "download-failed" };
    return { ok: true, buffer: Buffer.from(await data.arrayBuffer()) };
  } catch {
    return { ok: false, reason: "download-failed" };
  }
}

/** Texte d'un PDF, tronqué ; chaîne vide si le PDF n'a pas de couche texte. Lève si le PDF est illisible. */
export async function readPdfText(buffer: Buffer): Promise<string> {
  const { PDFParse } = await import("pdf-parse");
  const parser = new PDFParse({ data: buffer });
  const result = await parser.getText();
  return result.text?.trim().slice(0, DOCUMENT_FULLTEXT_MAX_LENGTH) ?? "";
}

export async function extractAndStoreFullText(documentId: string, storagePath: string): Promise<void> {
  try {
    const file = await downloadDocumentFile(storagePath);
    if (!file.ok) return;
    const fullText = await readPdfText(file.buffer);
    if (fullText) {
      await prisma.document.update({ where: { id: documentId }, data: { fullText } });
    }
  } catch {
    // Silently ignore - full text is a best-effort enrichment
  }
}
