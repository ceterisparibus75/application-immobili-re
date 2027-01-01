import { PDFDocument, rgb } from "pdf-lib";
import sharp from "sharp";

type Sheet = "text" | "mixed" | "short" | "logo" | "scan" | "blank" | "white" | "whiteScan" | "drawing";

/** Le montant n'apparaît que dans l'image. Chaque feuille reste à son index original. */
export async function valuationPages(...sheets: Sheet[]) {
  const doc = await PDFDocument.create();
  const picture = async (label: string) => doc.embedPng(await sharp(Buffer.from(
    `<svg width="640" height="320" xmlns="http://www.w3.org/2000/svg"><rect width="640" height="320" fill="white"/><text x="20" y="130" font-size="24">${label}</text></svg>`,
  )).png().toBuffer());
  const amount = await picture("Conclusion fictive 245 000 EUR");
  const logo = await picture("SCI");
  const white = await picture("");
  for (const [index, kind] of sheets.entries()) {
    const page = doc.addPage([640, 500]);
    if (["mixed", "text", "logo", "short"].includes(kind)) {
      page.drawText(`Rapport fictif feuille ${index + 1}`, { x: 16, y: 460, size: 12 });
      if (kind !== "short") for (let i=0;i<4;i++) {
        page.drawText("Expertise du local commercial et annexes.", { x:16, y:430-i*20, size:12 });
      }
    }
    if (kind === "mixed" || kind === "short" || kind === "scan") page.drawImage(amount);
    if (kind === "logo") page.drawImage(logo, { width:48, height:24 });
    if (kind === "whiteScan") page.drawImage(white);
    if (kind === "white" || kind === "drawing") {
      page.drawRectangle({ width:640, height:500, color:kind === "white" ? rgb(1,1,1) : rgb(0,0,0) });
    }
  }
  return Buffer.from(await doc.save());
}
