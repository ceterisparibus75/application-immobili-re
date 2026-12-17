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

/** Délai maximal d'un téléchargement depuis le stockage, au dépôt (revue R18). */
export const DOCUMENT_DOWNLOAD_TIMEOUT_MS = 30_000;

/**
 * Pages analysées au plus (revue R19) : seuls 100 000 caractères sont gardés ;
 * 60 pages de texte en donnent de l'ordre de 100 000 à 200 000. L'analyse d'un PDF
 * de 10 000 pages passait de 96 s à 2,4 s (mesure de la relecture).
 */
export const DOCUMENT_FULLTEXT_MAX_PAGES = 60;

/**
 * Taille au-delà de laquelle un PDF n'est pas analysé (revue R19), au dépôt comme
 * la nuit : 50 Mo (le dépôt accepte jusqu'à 100 Mo). Un tel fichier reste sans
 * texte et n'est pas trouvable par son contenu.
 */
export const DOCUMENT_FULLTEXT_MAX_FILE_SIZE = 50 * 1024 * 1024;

export type DocumentFileDownload =
  | { ok: true; buffer: Buffer }
  | { ok: false; reason: StorageErrorKind | "not-configured"; error?: unknown };

/**
 * Classement d'une erreur du stockage (décision « Selon le message » du
 * 17/12/2026) :
 * - `not-found` : fichier absent, reconnu au seul message « Object not found » ou
 *   au code `NoSuchKey` (jamais à un 404 seul) ;
 * - `misconfigured` : « Bucket not found » / `NoSuchBucket`, et toute autre
 *   réponse 4xx non reconnue (404 nu, page HTML, réponse illisible, 401, 403…) :
 *   la configuration est en cause, pas le fichier ;
 * - `unavailable` : délai dépassé, 408, 429, 5xx, erreur réseau : passager.
 * Limite connue : une clé qui n'est pas la clé de service, ou l'URL d'un autre
 * projet Supabase, répondent elles aussi « Object not found » (objet masqué par la
 * sécurité des lignes) — indiscernable d'un fichier réellement absent.
 */
export type StorageErrorKind = "not-found" | "misconfigured" | "unavailable";

export function classifyStorageError(error: unknown): StorageErrorKind {
  if (!error || typeof error !== "object") return "unavailable";
  const e = error as { status?: unknown; statusCode?: unknown; code?: unknown; message?: unknown };
  const message = typeof e.message === "string" ? e.message : "";
  const codes = [e.statusCode, e.code].map((c) => (c === undefined || c === null ? "" : String(c)));
  if (codes.includes("NoSuchKey") || /^\s*object not found\s*$/i.test(message)) return "not-found";
  if (codes.includes("NoSuchBucket") || /bucket not found/i.test(message)) return "misconfigured";
  const status = typeof e.status === "number" ? e.status : Number.NaN;
  if (Number.isFinite(status) && status >= 400 && status < 500 && status !== 408 && status !== 429) return "misconfigured";
  return "unavailable";
}

/** Télécharge un fichier du stockage (clé de service), en `timeoutMs` au plus (30 s par défaut). */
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
    return { ok: false, reason: classifyStorageError(result.error), error: result.error };
  } catch (error) {
    return { ok: false, reason: "unavailable", error };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Erreurs propres au fichier (décision « Erreurs du fichier » du 17/12/2026) :
 * exceptions de pdf-parse 2 / pdf.js `InvalidPDFException` (pas un PDF, fichier
 * tronqué), `PasswordException` (PDF protégé) et `FormatError` (structure
 * corrompue). Reconnues par leur nom, que pdf-parse les ait converties
 * (`getException`) ou que pdf.js les lève directement. Toute autre exception
 * (module ou worker introuvable, erreur inattendue) n'est PAS une erreur du fichier.
 */
const PDF_FILE_ERROR_NAMES = new Set(["InvalidPDFException", "PasswordException", "FormatError"]);

export function isPdfFileError(error: unknown): boolean {
  return error instanceof Error && PDF_FILE_ERROR_NAMES.has(error.name);
}

/**
 * Texte des 60 premières pages d'un PDF, tronqué à 100 000 caractères ; chaîne
 * vide si le PDF n'a pas de couche texte. Lève si le PDF est illisible
 * (`isPdfFileError`) ou si l'analyse elle-même échoue.
 */
export async function readPdfText(buffer: Buffer): Promise<string> {
  const { PDFParse } = await import("pdf-parse");
  const parser = new PDFParse({ data: buffer });
  try {
    const result = await parser.getText({ first: DOCUMENT_FULLTEXT_MAX_PAGES });
    return result.text?.trim().slice(0, DOCUMENT_FULLTEXT_MAX_LENGTH) ?? "";
  } finally {
    await parser.destroy().catch(() => undefined);
  }
}

/**
 * Extraction au dépôt, en arrière-plan : mêmes bornes que la nuit (60 pages,
 * 50 Mo), téléchargement limité à 30 s. Tout échec laisse `fullText` NULL : le
 * document est repris par l'extraction de nuit (60 s de téléchargement), sauf s'il
 * dépasse 50 Mo.
 */
export async function extractAndStoreFullText(documentId: string, storagePath: string): Promise<void> {
  try {
    const file = await downloadDocumentFile(storagePath);
    if (!file.ok || file.buffer.length > DOCUMENT_FULLTEXT_MAX_FILE_SIZE) return;
    const fullText = await readPdfText(file.buffer);
    if (fullText) {
      await prisma.document.update({ where: { id: documentId }, data: { fullText } });
    }
  } catch {
    // Silently ignore - full text is a best-effort enrichment
  }
}
