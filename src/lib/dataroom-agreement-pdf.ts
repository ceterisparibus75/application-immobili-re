import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { mergeAgreement, type MergeFields } from "./dataroom-signature-templates";
import type { DocuSignPolicy } from "./dataroom-signature-policy";

export async function makeAgreementPdf(
  template: { pdf?: Uint8Array | null; title: string; text: string },
  fields: MergeFields,
  extra: DocuSignPolicy["additional"],
) {
  // Copie des seules pages. Refuser les formulaires et annotations pouvant être invisibles à la copie.
  const doc = await PDFDocument.create();
  if (template.pdf) {
    if (template.pdf.length > 650000 || Buffer.from(template.pdf.slice(0, 5)).toString() !== "%PDF-")
      throw Error("PDF invalide");
    const source = await PDFDocument.load(template.pdf, { throwOnInvalidObject: true });
    const count = source.getPageCount();
    if (!count || count > 40 || source.getPages().some((p) => (p.node.Annots()?.size() ?? 0) > 0))
      throw Error("PDF non aplati");
    for (const p of await doc.copyPages(source, source.getPageIndices())) doc.addPage(p);
  }
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.08, 0.15, 0.25);
  const muted = rgb(0.2, 0.35, 0.4);
  const newPage = () => doc.addPage([595, 842]);
  let page = newPage();
  let y = 770;
  function paragraph(text: string, size = 11, heading = false) {
    const font = heading ? bold : regular;
    const line = (value: string) => {
      if (y < 60) {
        page = newPage();
        y = 770;
      }
      page.drawText(value, { font, x: 48, y, size, color: heading ? muted : ink });
      y -= size * 1.52;
    };
    for (const block of text.normalize("NFC").split(/\r?\n/)) {
      let row = "";
      for (const word of block.trim().split(/\s+/)) {
        const candidate = row ? row + " " + word : word;
        if (font.widthOfTextAtSize(candidate, size) <= 490) {
          row = candidate;
          continue;
        }
        if (row) line(row);
        row = "";
        for (const c of word) {
          if (font.widthOfTextAtSize(row + c, size) > 490) {
            line(row);
            row = "";
          }
          row += c;
        }
      }
      line(row);
    }
    y -= 8;
  }
  paragraph(template.title, 19, true);
  paragraph(fields.societe_proprietaire + " · " + fields.reference_dataroom, 12, true);
  paragraph(
    "Édité le " + fields.date_edition + " pour " + fields.nom_destinataire + " (" + fields.email_destinataire + ")",
    10,
  );
  paragraph(mergeAgreement(template.text, fields));
  page = newPage();
  paragraph("Signatures", 20, true);
  const participants = [{ name: fields.nom_destinataire, email: fields.email_destinataire }, ...extra];
  participants.forEach((s, i) => {
    const top = 710 - i * 164;
    for (const [index, value] of [s.name, s.email].entries()) {
      const size = Math.min(11, 490 / regular.widthOfTextAtSize(value, 1));
      if (size < 6) throw Error("Identité trop longue");
      page.drawText(value, { x: 48, y: top - index * 16, font: regular, size, color: ink });
    }
    page.drawLine({ start: { x: 48, y: top - 121 }, end: { x: 545, y: top - 121 }, color: muted, thickness: 0.5 });
  });
  const bytes = await doc.save();
  if (bytes.length > 1000000 || doc.getPageCount() > 60) throw Error("Document trop volumineux");
  return { bytes, page: doc.getPageCount() };
}
