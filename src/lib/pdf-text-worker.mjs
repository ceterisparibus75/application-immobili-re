// Analyse isolée d'un PDF (décision « Lecture isolée » du 17/12/2026) : exécutée dans
// un worker_threads lancé par `readPdfText` (src/lib/document-fulltext.ts), avec un
// délai et un plafond de mémoire fixés par le fil principal. Un PDF piégé (flux
// compressé démesuré, pages très denses) ne bloque ainsi ni l'instance ni la tâche
// de nuit : le fil principal arrête le worker.
//
// Fichier JavaScript simple, chargé tel quel par Node (pas par le bundler) : sa
// présence dans le paquet Vercel, avec pdf-parse et pdfjs-dist, est assurée par
// `outputFileTracingIncludes` (next.config.ts).
import { parentPort, workerData } from "node:worker_threads";
import { PDFParse } from "pdf-parse";

const { data, maxPages, maxLength } = workerData;
const parser = new PDFParse({ data: new Uint8Array(data) });
try {
  // `pageJoiner: ""` : sans repère « -- N of M -- » entre les pages (ajouté par défaut
  // par pdf-parse 2, il faisait d'un PDF scanné un texte non vide).
  const result = await parser.getText({ first: maxPages, pageJoiner: "" });
  if (workerData.includePages) {
    let remaining = Math.min(maxLength, 25000);
    const pages = [];
    for (const page of result.pages) {
      if (!remaining) break;
      const text = page.text.trim().slice(0, remaining);
      pages.push(text);
      remaining -= text.length;
    }
    parentPort.postMessage({ ok: true, text: "", pages });
  } else {
    parentPort.postMessage({ ok: true, text: (result.text ?? "").trim().slice(0, maxLength) });
  }
} catch (error) {
  parentPort.postMessage({
    ok: false,
    name: error instanceof Error ? error.name : "Error",
    message: error instanceof Error ? error.message : String(error),
    details: error && typeof error.details === "string" ? error.details : undefined,
  });
} finally {
  await parser.destroy().catch(() => undefined);
}
