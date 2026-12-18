// PDF de test : fichiers réels de `src/test/fixtures/pdf/` (PDF à l'arbre de pages
// cassé, chiffré, tronqué, sans texte, avec texte) et PDF fabriqués à la demande
// (plusieurs pages, flux compressé démesuré).
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const FIXTURES = path.join(process.cwd(), "src/test/fixtures/pdf");

export type PdfFixture = "kid-entier" | "kids-non-tableau" | "chiffre-rc4" | "tronque" | "blank" | "texte-ok";

export function pdfFixture(name: PdfFixture): Buffer {
  return fs.readFileSync(path.join(FIXTURES, `${name}.pdf`));
}

/** Assemble un PDF à partir de ses objets (corps déjà encodés), table xref comprise. */
function assemble(objects: Buffer[]): Buffer {
  const parts: Buffer[] = [Buffer.from("%PDF-1.7\n", "latin1")];
  const offsets: number[] = [];
  let length = parts[0].length;
  objects.forEach((body, i) => {
    offsets.push(length);
    const chunk = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`, "latin1"), body, Buffer.from("\nendobj\n", "latin1")]);
    parts.push(chunk);
    length += chunk.length;
  });
  const xref =
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` +
    offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("") +
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${length}\n%%EOF\n`;
  parts.push(Buffer.from(xref, "latin1"));
  return Buffer.concat(parts);
}

const obj = (text: string) => Buffer.from(text, "latin1");
const stream = (content: Buffer, filter = "") =>
  Buffer.concat([obj(`<< /Length ${content.length}${filter} >>\nstream\n`), content, obj("\nendstream")]);
const FONT = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";

/** PDF de `pages` pages ; la page k contient « Page k ». */
export function textPdf(pages: number): Buffer {
  // 1 catalogue, 2 arbre, 3 police, puis (page, contenu) par page.
  const kids = Array.from({ length: pages }, (_, i) => `${4 + i * 2} 0 R`).join(" ");
  const objects = [obj("<< /Type /Catalog /Pages 2 0 R >>"), obj(`<< /Type /Pages /Kids [${kids}] /Count ${pages} >>`), obj(FONT)];
  for (let k = 1; k <= pages; k++) {
    const contentRef = 4 + (k - 1) * 2 + 1;
    objects.push(obj(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${contentRef} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`));
    objects.push(stream(obj(`BT /F1 12 Tf 72 700 Td (Page ${k}) Tj ET`)));
  }
  return assemble(objects);
}

/**
 * PDF piégé : `pages` pages partageant un même flux compressé de `lines` lignes de
 * texte (quelques dizaines de Ko compressés, des dizaines de Mo une fois lus).
 */
export function compressedBombPdf(lines: number, pages: number): Buffer {
  const line = "BT /F1 9 Tf 20 20 Td (Bail commercial loyer xxxxxxxxxxxxxxxxxxxxxxxx) Tj ET\n";
  const content = zlib.deflateSync(Buffer.from(line.repeat(lines), "latin1"), { level: 9 });
  return assemble([
    obj("<< /Type /Catalog /Pages 2 0 R >>"),
    obj(`<< /Type /Pages /Kids [${Array(pages).fill("3 0 R").join(" ")}] /Count ${pages} >>`),
    obj("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>"),
    stream(content, " /Filter /FlateDecode"),
    obj(FONT),
  ]);
}
