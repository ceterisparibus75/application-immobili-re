// Lecture d'un relevé CSV / XLSX selon le choix des colonnes (dernier lot, 17/12/2026), sur la
// lecture unique de l'import bancaire : `buildStatementRows` puis `classifyStatementRows`.
// Cas repris de l'ancien module `bank-statement-mapping` (fusion avec imports-utilisateurs) ;
// écarts assumés : dates rendues en « AAAA-MM-JJ » (A236) et montant nul REJETÉ avec son motif
// (A237), et non plus ignoré.
import { describe, expect, it } from "vitest";
import {
  buildStatementRows,
  classifyStatementRows,
  type StatementColumnMapping,
  type StatementImportRow,
} from "./bank-statement-import";

const SINGLE: StatementColumnMapping = {
  date: "Date", label: "Libellé", amount: "Montant", reference: "Réf", debit: "", credit: "", amountMode: "single",
};
const SPLIT: StatementColumnMapping = {
  date: "Date", label: "Libellé", amount: "", reference: "", debit: "Débit", credit: "Crédit", amountMode: "split",
};

/** Lignes importables, lignes en erreur (motif) et lignes ignorées, comme l'aperçu de l'écran. */
function lire(rows: Array<Record<string, string>>, mapping: StatementColumnMapping, lineNumbers?: number[]) {
  const built = buildStatementRows({ rows, lineNumbers }, mapping);
  const decisions = classifyStatementRows(built, []);
  return {
    rows: decisions.filter((d) => d.kind === "new").map((d) => built[d.index]),
    errors: decisions.flatMap((d) => (d.kind === "invalid" ? [{ line: d.line, reason: d.reason }] : [])),
    ignored: decisions.filter((d) => d.kind === "ignored").length,
  };
}

describe("relevé par colonnes — montants lus par parseImportAmount", () => {
  it("formats acceptés : 1 200,50 / 1.200,50 / 1,200.50 / -45,00 / (12,00), en centimes exacts", () => {
    const { rows, errors } = lire([
      { Date: "02/01/2026", Libellé: "VIR LOYER", Montant: "1 200,50", Réf: "A1" },
      { Date: "03/01/2026", Libellé: "VIR LOYER", Montant: "1.200,50", Réf: "" },
      { Date: "04/01/2026", Libellé: "VIR LOYER", Montant: "1,200.50", Réf: "" },
      { Date: "05/01/2026", Libellé: "PRLV EDF", Montant: "-45,00", Réf: "" },
      { Date: "06/01/2026", Libellé: "FRAIS", Montant: "(12,00)", Réf: "" },
    ], SINGLE);
    expect(errors).toEqual([]);
    expect(rows.map((r) => r.amount)).toEqual([1200.5, 1200.5, 1200.5, -45, -12]);
    expect(rows[0]).toEqual({ transactionDate: "2026-01-02", amount: 1200.5, label: "VIR LOYER", reference: "A1", line: 2 });
  });

  it("cellule illisible : ligne en erreur visible, jamais zéro ni ligne ignorée en silence", () => {
    const { rows, errors } = lire([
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
    const { rows, errors, ignored } = lire([
      { Date: "02/01/2026", Libellé: "VIR LOYER", Montant: "", Réf: "" },
      { Date: "", Libellé: "", Montant: "", Réf: "" },
    ], SINGLE);
    expect(rows).toEqual([]);
    expect(errors).toEqual([{ line: 2, reason: "Ligne 2 : montant absent." }]);
    expect(ignored).toBe(1);
  });

  it("montant nul : ligne rejetée avec son motif (affichée à l'aperçu)", () => {
    const { rows, errors } = lire([
      { Date: "02/01/2026", Libellé: "SOLDE", Montant: "0,00", Réf: "" },
    ], SINGLE);
    expect(rows).toEqual([]);
    expect(errors).toEqual([{ line: 2, reason: "Ligne 2 : montant nul (0,00 €), opération non importée." }]);
  });

  it("numéro de ligne d'origine repris du fichier", () => {
    const { errors } = lire([{ Date: "02/01/2026", Libellé: "X", Montant: "abc", Réf: "" }], SINGLE, [7]);
    expect(errors[0].line).toBe(7);
  });
});

describe("relevé par colonnes — dates contrôlées au calendrier", () => {
  it("31/02/2026 et date absente : lignes en erreur", () => {
    const { rows, errors } = lire([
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
    const { errors } = lire([{ Date: "02/01/2026", Libellé: " ", Montant: "10,00", Réf: "" }], SINGLE);
    expect(errors).toEqual([{ line: 2, reason: "Ligne 2 : libellé absent." }]);
  });
});

describe("relevé par colonnes — débit / crédit séparés", () => {
  it("débit = sortie, crédit = entrée, l'autre colonne vide ou à zéro", () => {
    const { rows, errors } = lire(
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
    const { rows, errors } = lire(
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

describe("relevé PDF lu par l'IA — contrôle avant l'envoi", () => {
  it("date inexistante et libellé vide signalés avec le numéro d'opération", () => {
    const pdfRows: StatementImportRow[] = [
      { transactionDate: "2026-02-31", amount: 10, label: "VIR", line: 1 },
      { transactionDate: "2026-02-28", amount: -5, label: "", line: 2 },
      { transactionDate: "2026-02-27", amount: 12.5, label: "PRLV", line: 3 },
    ];
    const errors = classifyStatementRows(pdfRows, []).flatMap((d) => (d.kind === "invalid" ? [{ line: d.line, reason: d.reason }] : []));
    expect(errors).toHaveLength(2);
    expect(errors[0]).toMatchObject({ line: 1 });
    expect(errors[0].reason).toContain("date « 2026-02-31 » invalide");
    expect(errors[1]).toEqual({ line: 2, reason: "Ligne 2 : libellé absent." });
  });
});
