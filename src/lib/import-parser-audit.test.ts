/// @vitest-environment node
/**
 * Préservation des données importées (audit Codex du 16/12/2026) — lecteur
 * réel (ExcelJS non simulé).
 */
import { describe, expect, it } from "vitest";
import { parseImportFile } from "./import-parser";

describe("A238 — le CSV est lu en texte, sans conversion automatique", () => {
  it("garde les zéros initiaux des codes postaux, téléphones, numéros de lot et SIRET", async () => {
    const csv = "Code postal;Téléphone;Lot;SIRET;Surface\n01000;0612345678;007;01234567800012;45,5\n";
    const parsed = await parseImportFile(Buffer.from(csv, "utf-8"), "contacts.csv");
    expect(parsed.rows[0]).toEqual({
      "Code postal": "01000",
      Téléphone: "0612345678",
      Lot: "007",
      SIRET: "01234567800012",
      Surface: "45,5",
    });
  });

  it("garde « TRUE », « #N/A » et les grands nombres tels quels", async () => {
    const csv = "A;B;C\nTRUE;#N/A;12345678901234567890\n";
    const parsed = await parseImportFile(Buffer.from(csv, "utf-8"), "x.csv");
    expect(parsed.rows[0]).toEqual({ A: "TRUE", B: "#N/A", C: "12345678901234567890" });
  });
});

describe("A239 — intitulés de colonnes en double", () => {
  it("refuse le fichier avec un message clair (même intitulé à la casse près)", async () => {
    const csv = "Nom;Email;email\nDupont;a@x.fr;b@x.fr\n";
    await expect(parseImportFile(Buffer.from(csv, "utf-8"), "locataires.csv")).rejects.toThrow(
      /plusieurs colonnes nommées « Email » \(colonnes B et C\)/,
    );
  });

  it("deux colonnes « Montant » : refus, aucune valeur écrasée en silence", async () => {
    const csv = "Date;Montant;Libellé;Montant\n01/02/2026;10,00;A;20,00\n";
    await expect(parseImportFile(Buffer.from(csv, "utf-8"), "releve.csv")).rejects.toThrow(/« Montant »/);
  });
});
