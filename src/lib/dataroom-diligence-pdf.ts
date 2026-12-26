import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import {
  indexationTitle,
  indexationDetail,
  indexationMetrics,
  indexationSummary,
  caution,
  priorities,
  status,
  summary,
  type Report,
} from "./dataroom-diligence-report";

export async function diligencePdf(r: Report) {
  const doc = await PDFDocument.create();
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const supported = new Set(regular.getCharacterSet());
  function clean(value: string) {
    return Array.from(value.normalize().replace(/\s+/gu, " "))
      .map((c) => (supported.has(c.codePointAt(0)!) ? c : "?"))
      .join("");
  }
  doc.setTitle("Rapport interne de due diligence");
  const ink = rgb(0.08, 0.15, 0.23),
    teal = rgb(0.03, 0.34, 0.34),
    pale = rgb(0.93, 0.97, 0.97),
    warning = rgb(0.56, 0.23, 0.05);
  let page = doc.addPage([595, 842]);
  let y = 0;
  function header() {
    page.drawText("MYGESTIA     /     DUE DILIGENCE", { x: 38, y: 797, size: 11, font: bold, color: teal });
    page.drawText("INTERNE   ·   CONFIDENTIEL", { x: 434, y: 797, size: 9, font: bold, color: ink });
    page.drawLine({ start: { x: 38, y: 782 }, end: { x: 557, y: 782 }, color: teal, thickness: 1 });
    y = 754;
  }
  function space(h: number) {
    if (y - h < 48) {
      page = doc.addPage([595, 842]);
      header();
    }
  }
  function text(value: string, size = 10, strong = false, color = ink, indent = 0) {
    const font = strong ? bold : regular;
    const lineHeight = size + 5;
    let line = "",
      width = 0;
    function flush() {
      space(lineHeight);
      page.drawText(line, { x: 38 + indent, y, font, size, color });
      y -= lineHeight;
      line = "";
      width = 0;
    }
    for (const word of clean(value).split(" ")) {
      const w = font.widthOfTextAtSize((line ? " " : "") + word, size);
      if (line && width + w > 518 - indent) flush();
      for (const char of (line ? " " : "") + word) {
        const c = font.widthOfTextAtSize(char, size);
        if (width + c > 518 - indent) flush();
        line += char;
        width += c;
      }
    }
    if (line) flush();
  }
  function title(label: string) {
    y -= 11;
    space(55);
    text(label, 14, true, teal);
    y -= 4;
  }
  header();
  text(r.name, 20, true);
  y -= 8;
  summary(r).forEach((s) => text(s));
  y -= 5;
  space(70);
  priorities(r).forEach(({ label, value }, i) => {
    const x = 38 + 131 * i;
    page.drawRectangle({ x, y: y - 45, width: 125, height: 53, color: pale });
    page.drawText(label, { x: x + 9, y: y - 8, size: 9, font: bold, color: teal });
    page.drawText(String(value), { x: x + 9, y: y - 34, size: 17, font: bold, color: ink });
  });
  y -= 64;
  text(caution, 9);
  text(
    "Les trois premiers compteurs concernent les exigences. Le dernier recense les observations sur pièces.",
    9,
  );
  title("01    Pièces obligatoires");
  if (!r.checks.length) text("Aucune exigence obligatoire définie.");
  const priority = (c: Report["checks"][number]) => (!c.source ? 0 : c.renewing ? 1 : 2);
  for (const c of [...r.checks].sort((a, b) => priority(a) - priority(b))) {
    space(35);
    text(c.section + " · " + c.label, 10, true);
    text(status(c), 10, false, priority(c) < 2 ? warning : ink, 12);
    y -= 3;
  }
  title("02    Points à vérifier");
  if (!r.pieces.some((p) => p.findings.length))
    text("Aucun écart identifié dans le périmètre contrôlé. Vérifier les originaux.");
  for (const [i, p] of r.pieces.entries()) {
    if (!p.findings.length) continue;
    space(38);
    text(i + 1 + ". " + p.name + " · v" + p.version, 10, true);
    p.findings.forEach((f) => text("• " + f, 10, false, ink, 12));
    y -= 4;
  }
  if (r.indexation) {
    title("03    Indexations locatives");
    text(
      indexationMetrics(r.indexation)
        .map((m) => m.label + " · " + m.value)
        .join("   /   "),
      10,
      true,
    );
    indexationSummary(r.indexation).forEach((line) => text(line, 9));
    for (const row of r.indexation.rows) {
      y -= 8;
      space(60);
      text(indexationTitle(row), 10, true, row.incomplete ? warning : ink);
      indexationDetail(row).forEach((line) => text(line, 9, false, ink, 12));
    }
  }
  title((r.indexation ? "04" : "03") + "    Inventaire et classement proposé");
  for (const [i, p] of r.pieces.entries()) {
    space(p.proposal ? 36 : 17);
    text(i + 1 + ". " + p.name + " · v" + p.version);
    if (p.proposal)
      text("Proposition GED — " + p.proposal.name + " (" + p.proposal.label + ")", 9, false, teal, 12);
  }
  doc.getPages().forEach((p, i) => {
    p.drawText("MyGestia   /   " + r.date.slice(0, 10) + " UTC", {
      x: 38,
      y: 28,
      size: 9,
      font: regular,
      color: teal,
    });
    p.drawText(i + 1 + " / " + doc.getPageCount(), { x: 503, y: 28, size: 9, font: bold, color: ink });
  });
  return doc.save();
}
