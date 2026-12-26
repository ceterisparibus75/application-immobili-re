// Exécuté par Node hors du bundle, une page par tâche avec plafond de durée.
// Ne jamais retourner de tampon source : les zones noires sont appliquées
// directement aux pixels avant le nouvel encodage, sans couche de texte.
import { parentPort, workerData } from "node:worker_threads";
import { createCanvas, loadImage, GlobalFonts } from "@napi-rs/canvas";
import { join } from "node:path";
const fonts = join(process.cwd(), "node_modules/pdfjs-dist/standard_fonts/");
const { bytes, page, mime, masks, label } = workerData;
let source;
const fit = (w, h) => Math.min(1440 / w, 1900 / h);
try {
  let canvas,
    total = 1;
  if (mime === "application/pdf") {
    const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
    source = getDocument({
      standardFontDataUrl: fonts,
      data: new Uint8Array(bytes),
      isEvalSupported: false,
      maxImageSize: 24000000,
      stopAtErrors: true,
      disableFontFace: true,
    });
    const pdf = await source.promise;
    total = pdf.numPages;
    if (total > 1000 || page > total) throw Error();
    const sheet = await pdf.getPage(page);
    const base = sheet.getViewport({ scale: 1 });
    const viewport = sheet.getViewport({ scale: fit(base.width, base.height) });
    if (!(viewport.width >= 1 && viewport.width <= 1441 && viewport.height >= 1 && viewport.height <= 1901))
      throw Error();
    canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
    await sheet.render({ canvas, canvasContext: canvas.getContext("2d"), viewport }).promise;
  } else {
    if (page !== 1 || !["image/jpeg", "image/png"].includes(mime)) throw Error();
    const sharp = (await import("sharp")).default;
    const image = sharp(Buffer.from(bytes), { limitInputPixels: 24000000 });
    const meta = await image.metadata();
    if (!["jpeg", "png"].includes(meta.format)) throw Error();
    const sourceImage = await loadImage(
      await image.rotate().resize({ width: 1440, height: 1900, fit: "inside" }).png().toBuffer(),
    );
    canvas = createCanvas(sourceImage.width, sourceImage.height);
    canvas.getContext("2d").drawImage(sourceImage, 0, 0);
  }
  const ctx = canvas.getContext("2d"),
    w = canvas.width,
    h = canvas.height;
  ctx.fillStyle = "#000000";
  for (const m of masks) {
    if (m.page === page)
      ctx.fillRect(
        Math.floor(w * m.x) - 1,
        Math.floor(h * m.y) - 1,
        Math.ceil(w * m.w) + 3,
        Math.ceil(h * m.h) + 3,
      );
  }
  if (label) {
    ctx.textAlign = "center";
    ctx.translate(w / 2, h / 2);
    ctx.rotate(-Math.PI / 7);
    if (!GlobalFonts.registerFromPath(join(fonts, "LiberationSans-Bold.ttf"), "VisionSans")) throw Error();
    ctx.font = "28px VisionSans";
    const lines = label.match(/.{1,55}/gu) ?? [];
    for (const dy of [-1, 0, 1]) {
      for (const [i, line] of lines.entries()) {
        const y = dy * h * 0.3 + (i - (lines.length - 1) / 2) * 30;
        ctx.lineWidth = 2;
        ctx.strokeStyle = "rgba(255,255,255,0.70)";
        ctx.strokeText(line, 0, y, w * 0.87);
        ctx.fillStyle = "rgba(25,39,68,0.32)";
        ctx.fillText(line, 0, y, w * 0.87);
      }
    }
  }
  const jpeg = canvas.toBuffer("image/jpeg", 88);
  if (jpeg.byteLength > 3000000) throw Error();
  parentPort.postMessage({ jpeg, total });
} catch {
  parentPort.postMessage(null);
} finally {
  await source?.destroy().catch(() => {});
}
