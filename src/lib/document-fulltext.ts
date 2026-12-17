/**
 * Extraction du texte d'un PDF déposé (recherche dans le contenu de la GED).
 * Traitement local (`pdf-parse`) : ce n'est PAS une lecture IA — aucun appel à un
 * modèle, aucun quota de lectures IA consommé (`consumeAiQuota` n'est pas appelé).
 *
 * Utilisée au dépôt (`/api/documents/register`, `/api/documents/upload-version`,
 * en arrière-plan) et par l'extraction de nuit des PDF restés sans texte
 * (`/api/cron/extract-document-text`, `src/lib/document-text-backfill.ts`).
 */
import { createClient } from "@supabase/supabase-js";
import { env } from "@/lib/env";
import { prisma } from "@/lib/prisma";

/** Longueur maximale conservée (caractères). */
export const DOCUMENT_FULLTEXT_MAX_LENGTH = 100_000;

/** Délai maximal d'un téléchargement depuis le stockage (revue R18). */
export const DOCUMENT_DOWNLOAD_TIMEOUT_MS = 30_000;

export type DocumentFileDownload =
  | { ok: true; buffer: Buffer }
  /**
   * `not-found` : le stockage répond que le fichier n'existe pas (404, ou 400
   * « Object not found » de Supabase). `unavailable` : tout le reste — délai
   * dépassé, erreur 5xx, limite de débit, erreur réseau — sans conclusion sur le
   * fichier. `not-configured` : stockage non configuré.
   */
  | { ok: false; reason: "not-configured" | "not-found" | "unavailable" };

/** Vrai si l'erreur du stockage signifie « fichier absent ». */
export function isStorageNotFound(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const e = error as { status?: unknown; statusCode?: unknown; message?: unknown };
  if (e.status === 404 || e.statusCode === "404" || e.statusCode === 404 || e.statusCode === "NoSuchKey") return true;
  return typeof e.message === "string" && /object not found/i.test(e.message);
}

/** Télécharge un fichier du stockage (clé de service), en 30 s au plus. */
export async function downloadDocumentFile(
  storagePath: string,
  timeoutMs: number = DOCUMENT_DOWNLOAD_TIMEOUT_MS,
): Promise<DocumentFileDownload> {
  const supabaseUrl = env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !supabaseKey) return { ok: false, reason: "not-configured" };
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const supabase = createClient(supabaseUrl, supabaseKey);
    const bucket = env.SUPABASE_STORAGE_BUCKET ?? "documents";
    const download = (async (): Promise<{ buffer: Buffer } | { error: unknown }> => {
      const { data, error } = await supabase.storage.from(bucket).download(storagePath, {}, { signal: controller.signal });
      if (error || !data) return { error };
      return { buffer: Buffer.from(await data.arrayBuffer()) };
    })();
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error("Téléchargement trop long"));
      }, timeoutMs);
    });
    const result = await Promise.race([download, timeout]);
    if ("buffer" in result) return { ok: true, buffer: result.buffer };
    return { ok: false, reason: isStorageNotFound(result.error) ? "not-found" : "unavailable" };
  } catch {
    return { ok: false, reason: "unavailable" };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Texte d'un PDF, tronqué ; chaîne vide si le PDF n'a pas de couche texte. Lève si le PDF est illisible. */
export async function readPdfText(buffer: Buffer): Promise<string> {
  const { PDFParse } = await import("pdf-parse");
  const parser = new PDFParse({ data: buffer });
  try {
    const result = await parser.getText();
    return result.text?.trim().slice(0, DOCUMENT_FULLTEXT_MAX_LENGTH) ?? "";
  } finally {
    await parser.destroy().catch(() => undefined);
  }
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
