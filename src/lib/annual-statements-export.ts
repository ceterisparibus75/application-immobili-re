import { neutralizeCsvFormula } from "@/lib/export-csv";
import type { AnnualStatementLine, AnnualStatements } from "@/actions/annual-statements";
import { toAccountingDateKey } from "@/lib/accounting-dates";

function escapeCsvValue(value: string | number): string {
  const text = neutralizeCsvFormula(String(value));
  if (!/[;"\r\n]/.test(text)) return text;
  return `"${text.replaceAll("\"", "\"\"")}"`;
}

function formatCsvAmount(amount: number): string {
  return amount.toFixed(2).replace(".", ",");
}

// Jour comptable Europe/Paris (AAAA-MM-JJ), comme le FEC et le grand livre
// (A19, audit du 17/12/2026) : toISOString lisait le jour UTC.
function formatCsvDate(date: Date): string {
  return toAccountingDateKey(date);
}

function pushSection(rows: string[][], section: string, lines: AnnualStatementLine[], total: number): void {
  for (const line of lines) {
    rows.push([section, line.code, line.label, formatCsvAmount(line.amount)]);
  }
  rows.push([section, "TOTAL", `Total ${section.toLowerCase()}`, formatCsvAmount(total)]);
}

// Actif présenté en brut / amortissements et dépréciations / net (A389, audit
// du 16/12/2026) : la colonne « Montant » reste le net.
function pushAssetSection(rows: string[][], statements: AnnualStatements): void {
  const { assets, totalAssets, totalGrossAssets, totalDepreciation } = statements.balanceSheet;
  for (const line of assets) {
    rows.push([
      "Actif",
      line.code,
      line.label,
      formatCsvAmount(line.amount),
      formatCsvAmount(line.gross ?? line.amount),
      formatCsvAmount(line.depreciation ?? 0),
    ]);
  }
  rows.push([
    "Actif",
    "TOTAL",
    "Total actif",
    formatCsvAmount(totalAssets),
    formatCsvAmount(totalGrossAssets),
    formatCsvAmount(totalDepreciation),
  ]);
}

export function annualStatementsToCsv(statements: AnnualStatements): string {
  const rows: string[][] = [
    ["Exercice", String(statements.fiscalYear.year)],
    ["Nature", "Bilan de gestion et résultat simplifié"],
    ["Usage", "Document de pilotage interne hors liasse fiscale"],
    ["Période", `${formatCsvDate(statements.fiscalYear.startDate)} au ${formatCsvDate(statements.fiscalYear.endDate)}`],
    [],
    ["Section", "Compte", "Intitulé", "Montant", "Brut", "Amortissements et dépréciations"],
  ];

  pushAssetSection(rows, statements);
  pushSection(rows, "Passif", statements.balanceSheet.liabilities, statements.balanceSheet.totalLiabilities);
  pushSection(rows, "Charges", statements.incomeStatement.charges, statements.incomeStatement.totalCharges);
  pushSection(rows, "Produits", statements.incomeStatement.products, statements.incomeStatement.totalProducts);
  rows.push(["Résultat", "RESULTAT", "Résultat de l'exercice", formatCsvAmount(statements.incomeStatement.result)]);

  // Contrôles reportés dans le fichier (A390, A392) : comptes sans classe
  // connue présentés selon leur solde, et écart éventuel actif − passif.
  for (const account of statements.balanceSheet.unclassified) {
    rows.push([
      "Avertissement",
      account.code,
      `${account.label} : compte auxiliaire sans compte collectif, solde ${account.side === "ACTIF" ? "débiteur présenté à l’actif" : "créditeur présenté au passif"}`,
      // Valeur absolue : le sens est dans l'intitulé (relecture du 16/12/2026, m2).
      formatCsvAmount(Math.abs(account.balance)),
    ]);
  }
  for (const account of statements.balanceSheet.abnormalContraAccounts) {
    rows.push([
      "Avertissement",
      account.code,
      `${account.label} : amortissement ou dépréciation au solde débiteur (net supérieur au brut), à vérifier`,
      formatCsvAmount(account.debitBalance),
    ]);
  }
  // Reprise compte par compte des à-nouveaux (A560) : chaque écart est listé.
  const openingCheck = statements.balanceSheet.openingCheck;
  for (const discrepancy of openingCheck?.discrepancies ?? []) {
    rows.push([
      "Avertissement",
      discrepancy.code,
      `${discrepancy.label} : à-nouveau ${formatCsvAmount(discrepancy.actual)} pour un solde de clôture ${openingCheck.previousYear ?? ""} de ${formatCsvAmount(discrepancy.expected)} (débit − crédit)`,
      formatCsvAmount(discrepancy.actual - discrepancy.expected),
    ]);
  }
  rows.push(
    statements.balanceSheet.balanced
      ? ["Contrôle", "EQUILIBRE", "Actif et passif égaux au centime", formatCsvAmount(0)]
      : ["Contrôle", "ECART", "Écart actif − passif", formatCsvAmount(statements.balanceSheet.gap)]
  );

  return `${rows.map((row) => row.map(escapeCsvValue).join(";")).join("\r\n")}\r\n`;
}

export function annualStatementsCsvFilename(statements: AnnualStatements): string {
  return `bilan-gestion-${statements.fiscalYear.year}.csv`;
}
