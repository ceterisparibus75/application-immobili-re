/**
 * Extraction du texte d'un PDF déposé (recherche dans le contenu de la GED).
 * Traitement local (`pdf-parse`) : ce n'est PAS une lecture IA — aucun appel à un
 * modèle, aucun quota de lectures IA consommé (`consumeAiQuota` n'est pas appelé).
 *
 * L'analyse se fait dans un worker_threads borné en temps et en mémoire
 * (`readPdfText`, `src/lib/pdf-text-worker.mjs`).
 *
 * Utilisée au dépôt (`/api/documents/register`, `/api/documents/upload-version`,
 * en arrière-plan) et par l'extraction de nuit des PDF restés sans texte
 * (`/api/cron/extract-document-text`, `src/lib/document-text-backfill.ts`).
 */
import { maskIbansInText } from "@/lib/iban-text-mask";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { createClient } from "@supabase/supabase-js";
import { env } from "@/lib/env";
import { prisma } from "@/lib/prisma";

/** Longueur maximale conservée (caractères). */
export const DOCUMENT_FULLTEXT_MAX_LENGTH = 100_000;

/** Délai maximal d'un téléchargement depuis le stockage, au dépôt. */
export const DOCUMENT_DOWNLOAD_TIMEOUT_MS = 30_000;

/**
 * Pages analysées au plus : seuls 100 000 caractères sont gardés ; 60 pages de
 * texte en donnent de l'ordre de 100 000 à 200 000. L'analyse d'un PDF de 10 000
 * pages passe de 96 s à moins de 2,5 s. Ne borne pas le contenu d'une page : le
 * délai et le plafond de mémoire du worker s'en chargent.
 */
export const DOCUMENT_FULLTEXT_MAX_PAGES = 60;

/**
 * Taille au-delà de laquelle un PDF n'est pas analysé, au dépôt comme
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

/** Délai maximal de l'analyse d'un PDF (worker arrêté au-delà). */
export const DOCUMENT_FULLTEXT_PARSE_TIMEOUT_MS = 30_000;
/** Plafond du tas V8 du worker d'analyse (Mo). */
export const DOCUMENT_FULLTEXT_PARSE_MAX_HEAP_MB = 512;

/**
 * Analyse arrêtée faute de temps ou de mémoire (décision « Lecture isolée ») :
 * traitée comme une erreur du fichier, le document est marqué et ne revient pas
 * chaque nuit.
 */
export class PdfAnalysisLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PdfAnalysisLimitError";
  }
}

/**
 * Erreurs propres au fichier (décisions « Erreurs du fichier », « Le marquer » et
 * « Lecture isolée » du 17/12/2026) :
 * - `InvalidPDFException` (pas un PDF, fichier tronqué ou vide), `PasswordException`
 *   (PDF protégé), `FormatError` ;
 * - `UnknownErrorException` dont les détails commencent par « FormatError: »
 *   (structure corrompue, par exemple un arbre de pages cassé) ;
 * - `RangeError` (texte trop long pour une chaîne) et `PdfAnalysisLimitError`
 *   (délai ou plafond de mémoire du worker dépassé).
 * Toute autre exception (module ou worker introuvable, erreur inattendue) n'est PAS
 * une erreur du fichier : la tâche de nuit s'arrête sans rien marquer.
 *
 * DÉPENDANCE AU TEXTE DE PDF.JS, à revérifier à chaque mise à jour de pdf-parse ou
 * de pdfjs-dist : le worker de pdf.js ne transmet que cinq noms d'exception
 * (`wrapReason`, pdfjs-dist 5.4.296 : AbortException, InvalidPDFException,
 * PasswordException, ResponseException, UnknownErrorException) ; toute autre erreur,
 * dont `FormatError`, arrive en `UnknownErrorException` avec `details` =
 * « FormatError: <message> ». Les tests de `document-fulltext.test.ts` lisent de
 * vrais PDF à l'arbre de pages cassé et échouent si ce texte change.
 */
const PDF_FILE_ERROR_NAMES = new Set(["InvalidPDFException", "PasswordException", "FormatError", "RangeError", "PdfAnalysisLimitError"]);

export function isPdfFileError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (PDF_FILE_ERROR_NAMES.has(error.name)) return true;
  const details = (error as { details?: unknown }).details;
  return error.name === "UnknownErrorException" && typeof details === "string" && details.startsWith("FormatError:");
}

/** Chemin du worker d'analyse (fichier tracé dans le paquet : next.config.ts). */
export const PDF_TEXT_WORKER_PATH = path.join(/* turbopackIgnore: true */ process.cwd(), "src/lib/pdf-text-worker.mjs");

type ReportCoverage = {
  pageCount: number;
  complete: boolean;
  pagesWithText: number;
  hasImage: boolean;
  imagePages: number[];
  drawingPages: number[];
  blankPages: number[];
  characters: number;
};

type PdfResult = { text: string; pages?: string[]; report?: ReportCoverage };
type WorkerReply =
  | ({ ok: true } & PdfResult)
  | { ok: false; name: string; message: string; details?: string };

/**
 * Texte des 60 premières pages d'un PDF, tronqué à 100 000 caractères, sans repère
 * de page ; chaîne vide si le PDF n'a pas de couche texte. Analyse dans un worker
 * (`src/lib/pdf-text-worker.mjs`) limité à 30 s et 512 Mo de tas : au-delà, le
 * worker est arrêté et `PdfAnalysisLimitError` est levée. Lève l'erreur de pdf.js si
 * le PDF est illisible (`isPdfFileError`), ou une autre erreur si l'analyse elle-même
 * est impossible (worker introuvable…).
 */
export async function readPdfText(
  buffer: Buffer,
  options: { timeoutMs?: number; maxHeapMb?: number; workerPath?: string } = {},
): Promise<string> {
  return (await parsePdf(buffer, options, false)).text;
}

/** Garde l’index des pages blanches, indispensables pour les citations. */
export async function readPdfPages(buffer: Buffer, timeoutMs = 5500): Promise<string[]> {
  const result = await parsePdf(buffer, { timeoutMs }, true);
  return result.pages ?? [];
}

/** Lecture bornée avec couverture explicite, réservée aux rapports de valorisation. */
export async function readReportPdf(buffer: Buffer) {
  const { text, report } = await parsePdf(buffer, {}, false, true);
  if (!report) throw new Error("Couverture de lecture indisponible");
  return { text, ...report };
}

async function parsePdf(
  buffer: Buffer,
  options: { timeoutMs?: number; maxHeapMb?: number; workerPath?: string },
  includePages: boolean,
  report = false,
) {
  const timeoutMs = options.timeoutMs ?? DOCUMENT_FULLTEXT_PARSE_TIMEOUT_MS;
  const data = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer;
  // Worker créé par Reflect.construct et non par « new Worker(chemin) » : Turbopack analyse
  // « new Worker(...) », ne sait pas résoudre ce chemin connu seulement à l'exécution et tente
  // alors d'empaqueter tout le projet (tests et outils compris), ce qui fait échouer le build.
  // Le fichier du worker est ajouté au paquet par outputFileTracingIncludes (next.config.ts).
  const worker: Worker = Reflect.construct(Worker, [options.workerPath ?? PDF_TEXT_WORKER_PATH, {
    workerData: { data, includePages, report, maxPages: DOCUMENT_FULLTEXT_MAX_PAGES, maxLength: DOCUMENT_FULLTEXT_MAX_LENGTH },
    transferList: [data],
    resourceLimits: { maxOldGenerationSizeMb: options.maxHeapMb ?? DOCUMENT_FULLTEXT_PARSE_MAX_HEAP_MB },
    stdout: true,
    stderr: true,
  }]);
  // Avertissements de pdf.js (polices, canevas) : non affichés.
  worker.stdout.resume();
  worker.stderr.resume();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<PdfResult>((resolve, reject) => {
      let settled = false;
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        fn();
      };
      timer = setTimeout(() => {
        finish(() => reject(new PdfAnalysisLimitError(`Analyse du PDF arrêtée après ${Math.round(timeoutMs / 1000)} s`)));
      }, timeoutMs);
      worker.once("message", (reply: WorkerReply) => {
        // IBAN masqués dès l'extraction (revue de sécurité du 20/12/2026) : jamais stockés en clair.
        if (reply.ok) return finish(() => resolve({ report: reply.report, text: maskIbansInText(reply.text), pages: reply.pages?.map(value => maskIbansInText(value)) }));
        const error = new Error(reply.message) as Error & { details?: string };
        error.name = reply.name;
        if (reply.details !== undefined) error.details = reply.details;
        finish(() => reject(error));
      });
      worker.once("error", (error: Error & { code?: string }) => {
        finish(() =>
          reject(
            error.code === "ERR_WORKER_OUT_OF_MEMORY"
              ? new PdfAnalysisLimitError("Analyse du PDF arrêtée : plafond de mémoire atteint")
              : error,
          ),
        );
      });
      worker.once("exit", (code) => {
        finish(() => reject(new Error(`Analyse du PDF interrompue (code ${code})`)));
      });
    });
  } finally {
    if (timer) clearTimeout(timer);
    await worker.terminate().catch(() => undefined);
  }
}

/**
 * Extraction au dépôt, en arrière-plan : mêmes bornes que la nuit (60 pages,
 * 50 Mo, analyse isolée de 30 s et 512 Mo au plus), téléchargement limité à 30 s.
 * Tout échec laisse `fullText` NULL : le document est repris par l'extraction de
 * nuit (60 s de téléchargement), qui marque les erreurs du fichier ; un PDF de plus
 * de 50 Mo n'est lu ni au dépôt ni la nuit.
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
