/**
 * Utilitaire d'export CSV générique.
 * Gère les séparateurs français (;), l'encodage UTF-8 BOM,
 * et l'échappement des valeurs contenant des guillemets ou points-virgules.
 */

export interface CsvColumn<T> {
  header: string;
  accessor: (row: T) => string | number | null | undefined;
}

/** Caractères qui font interpréter une cellule comme une formule par Excel / LibreOffice. */
const FORMULA_TRIGGERS = ["=", "+", "-", "@", "\t", "\r"];

/** Montant ou nombre pur (ex. « -12,50 », « +3 ») : ne peut pas être une formule. */
const NUMERIC_LITERAL = /^[-+]?\d[\d\s.,]*$/;

/**
 * Neutralise l'injection de formule (CSV injection) : une cellule texte qui
 * commence par = + - @ tabulation ou retour chariot est préfixée d'une
 * apostrophe pour être affichée comme du texte par le tableur.
 */
export function neutralizeCsvFormula(str: string): string {
  if (str.length === 0 || !FORMULA_TRIGGERS.includes(str[0])) return str;
  if (NUMERIC_LITERAL.test(str)) return str;
  return `'${str}`;
}

/** Cellule toujours entre guillemets, quel que soit le séparateur. */
export function quotedCsvText(value: string): string {
  return `"${neutralizeCsvFormula(value).replace(/"/g, '""')}"`;
}

/** Échappe une valeur CSV (formules, guillemets, points-virgules, retours à la ligne) */
function escapeCsv(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  const str = typeof value === "number" ? String(value) : neutralizeCsvFormula(String(value));
  if (str.includes('"') || str.includes(";") || str.includes("\n") || str.includes("\r")) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/** Génère une string CSV à partir de données et colonnes */
export function generateCsv<T>(data: T[], columns: CsvColumn<T>[]): string {
  const headerRow = columns.map((c) => escapeCsv(c.header)).join(";");
  const dataRows = data.map((row) =>
    columns.map((c) => escapeCsv(c.accessor(row))).join(";")
  );
  return [headerRow, ...dataRows].join("\r\n");
}

/** Déclenche le téléchargement d'un fichier CSV côté client */
export function downloadCsv<T>(data: T[], columns: CsvColumn<T>[], filename: string): void {
  const csv = generateCsv(data, columns);
  // BOM UTF-8 pour que Excel reconnaisse l'encodage
  const bom = "\uFEFF";
  const blob = new Blob([bom + csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename.endsWith(".csv") ? filename : `${filename}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}
