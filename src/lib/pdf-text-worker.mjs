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
// PDF.js transfère son tampon. Conserver les octets du rapport pour vérifier
// les instructions de dessin des pages sans texte, sans exporter les images.
const bytes = new Uint8Array(data);
const parser = new PDFParse({ data: workerData.report ? bytes.slice() : bytes });

// Une feuille sans texte peut être un scan, une annexe graphique ou un séparateur.
// Ne jamais écarter un logo supposé décoratif sur la seule base de sa taille.
async function inspectPages(pages) {
  const { getDocument, OPS } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const source = getDocument({ data: bytes, isEvalSupported: false, stopAtErrors: true });
  const imageOps = new Set([
    OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageXObjectRepeat,
    OPS.paintImageMaskXObject, OPS.paintImageMaskXObjectRepeat,
    OPS.paintImageMaskXObjectGroup, OPS.paintInlineImageXObjectGroup,
  ].filter(Number.isInteger));
  const imagePages = [];
  const drawingPages = [];
  const blankPages = [];
  try {
    const doc = await source.promise;
    if (doc.numPages !== pages.length) throw new Error("Nombre de pages incohérent");
    for (const { num, text } of pages) {
      const page = await doc.getPage(num);
      try {
        const operators = await page.getOperatorList();
        const image = operators.fnArray.some((op) => imageOps.has(op));
        if (text.trim()) {
          if (image) imagePages.push(num);
          continue;
        }
        // Un fond blanc peut être peint ou provenir d’un scanner. Ne retenir
        // comme blanc qu’un rendu entièrement blanc, sans seuil de tolérance.
        if (!operators.fnArray.length || await isWhite(page)) blankPages.push(num);
        else if (image) imagePages.push(num);
        else drawingPages.push(num);
      } finally {
        page.cleanup();
      }
    }
    return { imagePages, drawingPages, blankPages };
  } finally {
    await source.destroy();
  }
}

async function isWhite(page) {
  const { createCanvas } = await import("@napi-rs/canvas");
  const base = page.getViewport({ scale: 1 });
  const scale = Math.min(2, 1600 / Math.max(base.width, base.height));
  const viewport = page.getViewport({ scale });
  if (!(viewport.width > 0 && viewport.height > 0 && viewport.width <= 1601 && viewport.height <= 1601)) {
    throw new Error("Dimensions de page invalides");
  }
  const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
  const canvasContext = canvas.getContext("2d");
  await page.render({ canvas, canvasContext, viewport, background: "white" }).promise;
  const pixels = canvasContext.getImageData(0, 0, canvas.width, canvas.height).data;
  for (let i = 0; i < pixels.length; i++) if (pixels[i] !== 255) return false;
  return true;
}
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
  } else if (workerData.report) {
    const pageCount = result.total;
    const complete = result.pages.length === pageCount && pageCount > 0;
    const parts = result.pages.filter((p) => p.text.trim().length > 0);
    const text = parts.map((p) => p.text).join("\n\n").trim();
    const pagesWithText = parts.length;
    const coverage = complete ? await inspectPages(result.pages) : { imagePages: [], drawingPages: [], blankPages: [] };
    const hasImage = coverage.imagePages.length > 0;
    parentPort.postMessage({
      ok: true,
      text: text.slice(0, maxLength),
      report: { pageCount, complete, pagesWithText, hasImage, ...coverage, characters: result.text.trim().length },
    });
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
