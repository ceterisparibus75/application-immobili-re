/// @vitest-environment node
/**
 * Intégrité de l'import bancaire (audit Codex du 16/12/2026) — scénarios de
 * l'audit sur la lecture réelle des fichiers (ExcelJS non simulé).
 */
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { parseImportFile } from "./import-parser";
import { parseImportDate } from "./date-parse";
import { buildStatementRows, classifyStatementRows, parseStatementAmount } from "./bank-statement-import";

const cents = (raw: unknown) => {
  const r = parseStatementAmount(raw);
  return r.status === "ok" ? r.cents : r.status;
};

const MAPPING = {
  date: "Date",
  amount: "Montant",
  label: "Libellé",
  reference: "",
  debit: "",
  credit: "",
  amountMode: "single" as const,
};

describe("A235 — montants du relevé", () => {
  it.each([
    ["125,00-", -12500],
    ["(125,00)", -12500],
    ["−125,00", -12500],
    ["–125,00", -12500],
    ["1 250,00 €", 125000],
    ["1 250,00 €", 125000],
    ["-1.234,56", -123456],
    ["1,234.56", 123456],
  ])("« %s » → %s centimes", (raw, expected) => {
    expect(cents(raw)).toBe(expected);
  });

  it.each(["12x34", "abc", "12,345", "--5"])("« %s » est une erreur, jamais zéro ni lecture partielle", (raw) => {
    expect(cents(raw)).toBe("invalid");
  });

  it("débit / crédit séparés : débit négatif, crédit positif, les deux renseignés = rejet", () => {
    const rows = buildStatementRows(
      {
        rows: [
          { Date: "01/02/2026", Libellé: "A", Débit: "125,00", Crédit: "" },
          { Date: "01/02/2026", Libellé: "B", Débit: "", Crédit: "(10,00)" },
          { Date: "01/02/2026", Libellé: "C", Débit: "5,00", Crédit: "6,00" },
          { Date: "01/02/2026", Libellé: "D", Débit: "1x2", Crédit: "" },
        ],
      },
      { ...MAPPING, amount: "", debit: "Débit", credit: "Crédit", amountMode: "split" },
    );
    expect(rows.map((r) => r.amount)).toEqual([-125, 10, null, null]);
    expect(rows[2].amountError).toContain("débit et crédit");
    expect(rows[3].amountError).toContain("1x2");
  });
});

describe("A235 (contre-audit) — signes combinés et symbole au milieu du nombre", () => {
  it.each(["(-125,00)", "(125,00-)", "(–125,00)", "1€25", "--125,00"])("« %s » est illisible", (raw) => {
    expect(cents(raw)).toBe("invalid");
  });

  it("buildStatementRows : la ligne est signalée (montant illisible), jamais +125 € ni 125 €", () => {
    const rows = buildStatementRows(
      {
        rows: [
          { Date: "01/02/2026", Libellé: "A", Montant: "(-125,00)" },
          { Date: "01/02/2026", Libellé: "B", Montant: "(125,00-)" },
          { Date: "01/02/2026", Libellé: "C", Montant: "1€25" },
          { Date: "01/02/2026", Libellé: "D", Montant: "(125,00)" },
          { Date: "01/02/2026", Libellé: "E", Montant: "€ 125,00" },
        ],
      },
      MAPPING,
    );
    expect(rows.map((r) => r.amount)).toEqual([null, null, null, -125, 125]);
    expect(rows[0].amountError).toContain("(-125,00)");
    expect(rows[1].amountError).toContain("(125,00-)");
    expect(rows[2].amountError).toContain("1€25");
  });
});

describe("A236 — dates du relevé", () => {
  it.each([
    ["05/02/2026", "2026-02-05"],
    ["05-02-2026", "2026-02-05"],
    ["05.02.2026", "2026-02-05"],
    ["2026-02-05", "2026-02-05"],
    ["5/2/2026", "2026-02-05"],
    ["29/02/2028", "2028-02-29"],
  ])("« %s » → %s", (raw, iso) => {
    expect(parseImportDate(raw)).toEqual({ status: "ok", value: iso });
  });

  it("dates Excel : objet Date (UTC) et numéro de série", () => {
    expect(parseImportDate(new Date(Date.UTC(2026, 1, 5)))).toEqual({ status: "ok", value: "2026-02-05" });
    expect(parseImportDate(45658)).toEqual({ status: "ok", value: "2025-01-01" });
    expect(parseImportDate(46058.75)).toEqual({ status: "ok", value: "2026-02-05" });
    expect(parseImportDate(61)).toEqual({ status: "ok", value: "1900-03-01" });
    expect(parseImportDate(60).status).toBe("invalid");
  });

  it.each([
    ["31/02/2026", "jour inexistant"],
    ["29/02/2026", "jour inexistant"],
    ["2026-13-01", "jour inexistant"],
    ["05/02/26", "ambiguë"],
    ["05/02-2026", "non reconnu"],
    ["Thu Feb 05 2026 01:00:00 GMT+0100", "non reconnu"],
    ["02/05/2026x", "non reconnu"],
  ])("« %s » : erreur explicite (%s)", (raw, motif) => {
    const r = parseImportDate(raw);
    expect(r.status).toBe("invalid");
    expect(r.status === "invalid" && r.reason).toContain(motif);
  });

  it("CSV : « 2026-02-05 » et « 05-02-2026 » restent du texte, lus le 5 février", async () => {
    const csv = "Date;Libellé;Montant\n2026-02-05;A;10,00\n05-02-2026;B;20,00\n";
    const parsed = await parseImportFile(Buffer.from(csv, "utf-8"), "releve.csv");
    expect(parsed.rows.map((r) => r.Date)).toEqual(["2026-02-05", "05-02-2026"]);
    const rows = buildStatementRows(parsed, MAPPING);
    expect(rows.map((r) => r.transactionDate)).toEqual(["2026-02-05", "2026-02-05"]);
  });

  it("XLSX : cellule au format date et numéro de série acceptés", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Relevé");
    ws.addRow(["Date", "Libellé", "Montant"]);
    ws.addRow([new Date(Date.UTC(2026, 1, 5)), "VIR", -125]);
    ws.addRow([46059, "PRLV", 12.5]);
    ws.getCell("A2").numFmt = "dd/mm/yyyy";
    const buffer = Buffer.from(await wb.xlsx.writeBuffer());

    const parsed = await parseImportFile(buffer, "releve.xlsx");
    expect(parsed.rows[0].Date).toBe("2026-02-05");
    const rows = buildStatementRows(parsed, MAPPING);
    expect(rows.map((r) => [r.transactionDate, r.amount])).toEqual([
      ["2026-02-05", -125],
      ["2026-02-06", 12.5],
    ]);
  });
});

describe("A237 — chaque ligne a un sort", () => {
  it("vide et total ignorés avec motif, montant nul et illisible rejetés", () => {
    const decisions = classifyStatementRows(
      [
        { transactionDate: "2026-02-05", amount: -125, label: "VIR", reference: "test-125", line: 2 },
        { transactionDate: "", amount: null, label: "", line: 3 },
        { transactionDate: "2026-02-05", amount: 0, label: "ANNUL", line: 4 },
        { transactionDate: "", amount: -292.1, label: "Total des opérations", line: 5 },
        { transactionDate: "2026-02-06", amount: null, label: "FRAIS", line: 6, amountError: "montant « 12x34 » illisible" },
        { transactionDate: "", amount: 10, label: "SANS DATE", line: 7 },
        { transactionDate: "2026-02-05", amount: -125, label: "VIR", reference: "test-125", line: 8 },
      ],
      [],
    );
    expect(decisions.map((d) => d.kind)).toEqual(["new", "ignored", "invalid", "ignored", "invalid", "invalid", "duplicate"]);
    const reasons = decisions.map((d) => ("reason" in d ? d.reason : ""));
    expect(reasons[1]).toBe("Ligne 3 : ligne vide.");
    expect(reasons[2]).toContain("Ligne 4 : montant nul");
    expect(reasons[3]).toContain("Ligne 5 : ligne de total");
    expect(reasons[4]).toBe("Ligne 6 : montant « 12x34 » illisible.");
    expect(reasons[5]).toBe("Ligne 7 : date absente.");
  });
});
