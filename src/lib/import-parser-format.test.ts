/// @vitest-environment node
/**
 * A242 (audit Codex du 16/12/2026) : format détecté par les premiers octets
 * (signature ZIP « PK » d'un XLSX), extension sans tenir compte de la casse.
 */
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { parseImportFile } from "./import-parser";

async function xlsxBuffer(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Feuille");
  ws.addRow(["Nom", "Code postal"]);
  ws.addRow(["Dupont", "01000"]);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

describe("A242 — détection du format", () => {
  it("« fichier.XLSX » est lu comme un classeur Excel", async () => {
    const parsed = await parseImportFile(await xlsxBuffer(), "fichier.XLSX");
    expect(parsed.headers).toEqual(["Nom", "Code postal"]);
    expect(parsed.rows).toEqual([{ Nom: "Dupont", "Code postal": "01000" }]);
  });

  it("un classeur Excel mal nommé « .csv » est reconnu à sa signature ZIP", async () => {
    const parsed = await parseImportFile(await xlsxBuffer(), "export.csv");
    expect(parsed.headers).toEqual(["Nom", "Code postal"]);
  });

  it("un « .xlsx » qui n'est pas un classeur : message clair", async () => {
    await expect(parseImportFile(Buffer.from("Nom;Email\nA;b@c.fr\n"), "faux.xlsx")).rejects.toThrow(
      /n'est pas un classeur Excel \(\.xlsx\) valide/,
    );
  });

  it("ancien format Excel 97-2003 (.xls) : refusé avec la marche à suivre", async () => {
    const ole = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]);
    await expect(parseImportFile(ole, "ancien.XLS")).rejects.toThrow(/Excel 97-2003/);
  });
});
