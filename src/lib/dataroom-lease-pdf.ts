import type { roomLeaseInventory } from "@/actions/dataroom-preparation";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

export async function leaseInventoryPdf(rows: Awaited<ReturnType<typeof roomLeaseInventory>>, now: Date) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const date = now.toLocaleDateString("fr-FR", { timeZone: "Europe/Paris" });
  const ink = rgb(0.08, 0.18, 0.31);
  const widths = [195, 88, 102, 85, 85, 102, 112];
  const money = new Intl.NumberFormat("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  for (let offset = 0; offset < rows.length; offset += 20) {
    const page = pdf.addPage([842, 595]);
    page.drawText("État locatif", { x: 36, y: 545, font: bold, size: 22, color: ink });
    page.drawText(date + "   /   " + String(offset / 20 + 1), { x: 703, y: 548, font, size: 10, color: ink });
    page.drawText(
      "Baux en cours ou en contentieux, sélection par lot principal. * Bail multi-lots, loyer du bail entier.",
      { x: 36, y: 520, font, size: 10, color: ink },
    );
    const draw = (cells: string[], y: number, header = false) => {
      let x = 36;
      page.drawRectangle({ x, y: y - 6, width: 769, height: 20, color: header ? ink : rgb(0.95, 0.97, 0.99) });
      cells.forEach((value, i) => {
        const face = header ? bold : font;
        let text = value.replace(/[\u00a0\u202f]/g, " ").replace(/[^ -~À-ÿ€—]/g, "?");
        while (face.widthOfTextAtSize(text, 9) > widths[i] - 12) text = text.slice(0, -1);
        page.drawText(text, { x: x + 5, y, font: face, size: 9, color: header ? rgb(1, 1, 1) : ink });
        x += widths[i];
      });
    };
    draw(["Immeuble", "Lot principal", "Bail", "Début", "Fin théorique", "Loyer HT (€)", "Fréquence"], 490, true);
    rows
      .slice(offset, offset + 20)
      .forEach((r, i) =>
        draw(
          [r.building, r.lot, r.lease + (r.multiple ? " *" : ""), r.start, r.end, money.format(r.rent), r.frequency],
          468 - 22 * i,
        ),
      );
  }
  return pdf.save();
}
