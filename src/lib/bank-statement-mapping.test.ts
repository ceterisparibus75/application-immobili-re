import { describe, expect, it } from "vitest";
import { mapStatementRows, type StatementColumnMapping } from "./bank-statement-mapping";

const SINGLE: StatementColumnMapping = {
  date: "Date", label: "Libellé", amount: "Montant", reference: "Réf", debit: "", credit: "", amountMode: "single",
};
const SPLIT: StatementColumnMapping = {
  date: "Date", label: "Libellé", amount: "", reference: "", debit: "Débit", credit: "Crédit", amountMode: "split",
};

describe("mapStatementRows — montants lus par parseImportAmount", () => {
  it("formats acceptés : 1 200,50 / 1.200,50 / 1,200.50 / -45,00 / (12,00), en centimes exacts", () => {
    const { rows, errors } = mapStatementRows([
      { Date: "02/01/2026", Libellé: "VIR LOYER", Montant: "1 200,50", Réf: "A1" },
      { Date: "03/01/2026", Libellé: "VIR LOYER", Montant: "1.200,50", Réf: "" },
      { Date: "04/01/2026", Libellé: "VIR LOYER", Montant: "1,200.50", Réf: "" },
      { Date: "05/01/2026", Libellé: "PRLV EDF", Montant: "-45,00", Réf: "" },
      { Date: "06/01/2026", Libellé: "FRAIS", Montant: "(12,00)", Réf: "" },
    ], SINGLE);
    expect(errors).toEqual([]);
    expect(rows.map((r) => r.amount)).toEqual([1200.5, 1200.5, 1200.5, -45, -12]);
    expect(rows[0]).toEqual({ transactionDate: "02/01/2026", amount: 1200.5, label: "VIR LOYER", reference: "A1", line: 2 });
  });

  it("cellule illisible : ligne en erreur visible, jamais zéro ni ligne ignorée en silence", () => {
    const { rows, errors } = mapStatementRows([
      { Date: "02/01/2026", Libellé: "VIR LOYER", Montant: "12a", Réf: "" },
      { Date: "03/01/2026", Libellé: "VIR LOYER", Montant: "1.200", Réf: "" },
      { Date: "04/01/2026", Libellé: "VIR LOYER", Montant: "750,00", Réf: "" },
    ], SINGLE);
    expect(rows).toHaveLength(1);
    expect(errors).toEqual([
      { line: 2, reason: "Ligne 2 : montant « 12a » illisible." },
      { line: 3, reason: "Ligne 3 : montant « 1.200 » illisible." },
    ]);
  });

  it("montant absent : erreur ; ligne entièrement vide : ignorée", () => {
    const { rows, errors, ignoredBlank } = mapStatementRows([
      { Date: "02/01/2026", Libellé: "VIR LOYER", Montant: "", Réf: "" },
      { Date: "", Libellé: "", Montant: "", Réf: "" },
    ], SINGLE);
    expect(rows).toEqual([]);
    expect(errors).toEqual([{ line: 2, reason: "Ligne 2 : montant absent." }]);
    expect(ignoredBlank).toBe(1);
  });

  it("montant nul : ligne ignorée et comptée (affichée à l'aperçu)", () => {
    const { rows, errors, ignoredZero } = mapStatementRows([
      { Date: "02/01/2026", Libellé: "SOLDE", Montant: "0,00", Réf: "" },
    ], SINGLE);
    expect(rows).toEqual([]);
    expect(errors).toEqual([]);
    expect(ignoredZero).toBe(1);
  });

  it("numéro de ligne d'origine repris du fichier", () => {
    const { errors } = mapStatementRows(
      [{ Date: "02/01/2026", Libellé: "X", Montant: "abc", Réf: "" }],
      SINGLE,
      [7],
    );
    expect(errors[0].line).toBe(7);
  });
});

describe("mapStatementRows — dates contrôlées au calendrier", () => {
  it("31/02/2026 et date absente : lignes en erreur", () => {
    const { rows, errors } = mapStatementRows([
      { Date: "31/02/2026", Libellé: "VIR", Montant: "10,00", Réf: "" },
      { Date: "", Libellé: "VIR", Montant: "10,00", Réf: "" },
      { Date: "2026-02-28", Libellé: "VIR", Montant: "10,00", Réf: "" },
    ], SINGLE);
    expect(rows).toHaveLength(1);
    expect(errors.map((e) => e.line)).toEqual([2, 3]);
    expect(errors[0].reason).toContain("date « 31/02/2026 » invalide");
    expect(errors[1].reason).toBe("Ligne 3 : date absente.");
  });

  it("libellé absent : erreur", () => {
    const { errors } = mapStatementRows([{ Date: "02/01/2026", Libellé: " ", Montant: "10,00", Réf: "" }], SINGLE);
    expect(errors).toEqual([{ line: 2, reason: "Ligne 2 : libellé absent." }]);
  });
});

describe("mapStatementRows — débit / crédit séparés", () => {
  it("débit = sortie, crédit = entrée, l'autre colonne vide ou à zéro", () => {
    const { rows, errors } = mapStatementRows(
      [
        { Date: "02/01/2026", Libellé: "PRLV", Débit: "45,10", Crédit: "" },
        { Date: "03/01/2026", Libellé: "VIR", Débit: "0,00", Crédit: "750,00" },
      ],
      SPLIT,
    );
    expect(errors).toEqual([]);
    expect(rows.map((r) => r.amount)).toEqual([-45.1, 750]);
  });

  it("débit illisible, débit ET crédit renseignés, aucun des deux : erreurs", () => {
    const { rows, errors } = mapStatementRows(
      [
        { Date: "02/01/2026", Libellé: "PRLV", Débit: "45,1O", Crédit: "" },
        { Date: "03/01/2026", Libellé: "VIR", Débit: "10,00", Crédit: "750,00" },
        { Date: "04/01/2026", Libellé: "VIR", Débit: "", Crédit: "" },
      ],
      SPLIT,
    );
    expect(rows).toEqual([]);
    expect(errors).toEqual([
      { line: 2, reason: "Ligne 2 : débit « 45,1O » illisible." },
      { line: 3, reason: "Ligne 3 : débit et crédit renseignés tous les deux, montant ambigu." },
      { line: 4, reason: "Ligne 4 : montant absent (ni débit ni crédit)." },
    ]);
  });
});

describe("checkStatementRows — relevé PDF lu par l'IA", () => {
  it("date inexistante et libellé vide signalés avec le numéro d'opération", async () => {
    const { checkStatementRows } = await import("./bank-statement-mapping");
    expect(
      checkStatementRows([
        { transactionDate: "2026-02-31", amount: 10, label: "VIR", line: 1 },
        { transactionDate: "2026-02-28", amount: -5, label: "", line: 2 },
        { transactionDate: "2026-02-27", amount: 12.5, label: "PRLV", line: 3 },
      ]),
    ).toEqual([
      { line: 1, reason: "Ligne 1 : date « 2026-02-31 » invalide (jour inexistant ou format non reconnu, attendu JJ/MM/AAAA ou AAAA-MM-JJ)." },
      { line: 2, reason: "Ligne 2 : libellé absent." },
    ]);
  });
});
