import ExcelJS from "exceljs";

/** Valeur typée d'une cellule : texte, nombre (XLSX) ou date Excel (XLSX). */
export type ImportCellValue = string | number | Date | null;

export type ParsedImportFile = {
  headers: string[];
  /** Texte de chaque cellule, par intitulé de colonne. Une date Excel est rendue « AAAA-MM-JJ ». */
  rows: Record<string, string>[];
  /** Numéro de ligne d'origine de chaque enregistrement (en-tête = ligne 1, lignes vides sautées). */
  lineNumbers?: number[];
  /** Lignes entièrement vides situées entre l'en-tête et la dernière ligne remplie. */
  emptyLines?: number[];
  /**
   * Valeurs typées alignées sur `rows` (A236) : `Date` pour une cellule Excel au
   * format date, nombre pour une cellule numérique XLSX (numéro de série d'une
   * date compris), texte sinon. Les CSV ne contiennent que du texte.
   */
  cellValues?: Record<string, ImportCellValue>[];
};

/** Fichier refusé à la lecture, avec un message en français destiné à l'utilisateur. */
export class ImportFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImportFileError";
  }
}

/** Lettre de colonne Excel (1 → A, 27 → AA). */
function columnLetter(index: number): string {
  let n = index;
  let out = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    out = String.fromCharCode(65 + r) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

/**
 * Intitulés en double (A239) : deux colonnes de même nom, à la casse et aux
 * espaces près, s'écrasaient l'une l'autre sans avertissement. Le fichier est
 * refusé avec les colonnes en cause.
 */
function assertDistinctHeaders(headers: string[]): void {
  const seen = new Map<string, number[]>();
  headers.forEach((header, index) => {
    const key = header.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
    const list = seen.get(key);
    if (list) list.push(index + 1);
    else seen.set(key, [index + 1]);
  });
  for (const columns of seen.values()) {
    if (columns.length < 2) continue;
    const letters = columns.map(columnLetter);
    const list = `${letters.slice(0, -1).join(", ")} et ${letters[letters.length - 1]}`;
    throw new ImportFileError(
      `Le fichier contient plusieurs colonnes nommées « ${headers[columns[0] - 1]} » (colonnes ${list}) : ` +
        "renommez-les pour que chaque intitulé soit unique, puis importez de nouveau le fichier.",
    );
  }
}

const ZIP_SIGNATURE = [0x50, 0x4b, 0x03, 0x04]; // « PK\x03\x04 » : un .xlsx est une archive ZIP
const OLE_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0]; // ancien classeur Excel 97-2003 (.xls)

function startsWith(buffer: Buffer, signature: number[]): boolean {
  return buffer.length >= signature.length && signature.every((byte, i) => buffer[i] === byte);
}

/**
 * Format d'un fichier importé (A242) : d'abord par ses premiers octets (signature
 * ZIP « PK » d'un classeur .xlsx), puis par son extension, sans tenir compte de
 * la casse (« fichier.XLSX » était lu comme un CSV). Un .xls (Excel 97-2003),
 * ou un « .xlsx » qui n'est pas un classeur, est refusé avec un message clair.
 */
export function detectImportFormat(buffer: Buffer, filename: string): "xlsx" | "csv" {
  if (startsWith(buffer, ZIP_SIGNATURE)) return "xlsx";
  const ext = filename.toLowerCase().split(".").pop() ?? "";
  if (startsWith(buffer, OLE_SIGNATURE) || ext === "xls") {
    throw new ImportFileError(
      `Le fichier « ${filename} » est au format Excel 97-2003 (.xls), qui n'est pas pris en charge : ` +
        "ouvrez-le dans Excel et enregistrez-le au format .xlsx ou CSV, puis importez-le de nouveau.",
    );
  }
  if (ext === "xlsx" || ext === "xlsm") {
    throw new ImportFileError(
      `Le fichier « ${filename} » n'est pas un classeur Excel (.xlsx) valide : enregistrez-le de nouveau ` +
        "depuis Excel au format .xlsx ou CSV.",
    );
  }
  return "csv";
}

/** Jour « AAAA-MM-JJ » d'une date Excel (ExcelJS la crée à minuit UTC). */
function excelDateToIsoDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** Nombre Excel débarrassé du bruit binaire (Excel garde 15 chiffres significatifs). */
function cleanExcelNumber(n: number): number {
  return Number(n.toPrecision(15));
}

type ParserCell = { text?: string; value?: unknown };

/** Valeur typée et texte d'une cellule, sans conversion implicite des dates (A236). */
function readCell(cell: ParserCell): { value: ImportCellValue; text: string } {
  let raw: unknown = cell.value;
  // Formule : on lit son résultat.
  if (raw && typeof raw === "object" && !(raw instanceof Date) && "result" in raw) {
    raw = (raw as { result?: unknown }).result;
  }
  if (raw instanceof Date) {
    if (isNaN(raw.getTime())) return { value: null, text: "" };
    const text = excelDateToIsoDay(raw);
    return { value: raw, text };
  }
  if (typeof raw === "number" && Number.isFinite(raw)) {
    const n = cleanExcelNumber(raw);
    return { value: n, text: String(n) };
  }
  const text = cell.text?.trim() ?? "";
  return { value: text, text };
}

/**
 * Lit un fichier CSV ou XLSX et rend ses lignes par intitulé de colonne.
 * Retire le BOM UTF-8 ; intitulés nettoyés des espaces. Aucune conversion de
 * date n'est faite à la lecture (A236) : une date reste son texte, une date
 * Excel est rendue « AAAA-MM-JJ » (et `Date` dans `cellValues`) ; la
 * conversion se fait colonne par colonne à la validation.
 */
export async function parseImportFile(
  buffer: Buffer,
  filename: string,
  csvReader: "node" | "browser" = "node",
): Promise<ParsedImportFile> {
  const isExcel = detectImportFormat(buffer, filename) === "xlsx";

  const workbook = new ExcelJS.Workbook();

  if (isExcel) {
    await workbook.xlsx.load(buffer as unknown as ExcelJS.Buffer);
  } else if (csvReader === "browser") {
    // Dans le navigateur, le lecteur CSV d’ExcelJS dépend de stream.Readable (Node).
    // Garder les cellules en texte et le même traitement des en-têtes et lignes vides.
    const Papa = await import("papaparse");
    const text = buffer.toString("utf-8").replace(/^\uFEFF/, "");
    const parsed = Papa.parse<string[]>(text, {
      delimiter: detectDelimiter(text),
      skipEmptyLines: false,
      dynamicTyping: false,
    });
    if (parsed.errors.length) {
      const row = parsed.errors[0].row;
      throw new ImportFileError(
        "CSV illisible" + (row === undefined ? "" : " à la ligne " + (row + 1)) +
        ". Vérifiez les guillemets et le séparateur avant de reprendre.",
      );
    }
    const sheet = workbook.addWorksheet("Relevé");
    sheet.addRows(parsed.data);
  } else {
    // CSV parsing
    let csvString = buffer.toString("utf-8");
    // Remove UTF-8 BOM if present
    if (csvString.charCodeAt(0) === 0xfeff) {
      csvString = csvString.slice(1);
    }
    const csvBuffer = Buffer.from(csvString, "utf-8");
    await workbook.csv.read(
      new (await import("stream")).Readable({
        read() {
          this.push(csvBuffer);
          this.push(null);
        },
      }),
      {
        parserOptions: {
          delimiter: detectDelimiter(csvString),
        },
        // Tout en texte, sans conversion automatique (A236, A238) : ni date (« 05-02-2026 »
        // était lu au 2 mai), ni nombre (« 01000 » devenait 1000 : codes postaux, téléphones,
        // numéros de lot, SIRET). La conversion se fait colonne par colonne à la validation.
        dateFormats: [],
        map: (datum: string) => datum,
      }
    );
  }

  const worksheet = workbook.worksheets[0];
  if (!worksheet || worksheet.rowCount === 0) {
    return { headers: [], rows: [] };
  }

  // Extract headers from first row
  const headerRow = worksheet.getRow(1);
  const headers: string[] = [];
  headerRow.eachCell({ includeEmpty: true }, (cell, colNumber) => {
    const value = cell.text?.trim() ?? "";
    headers[colNumber - 1] = value;
  });

  // Filter out empty trailing headers
  while (headers.length > 0 && !headers[headers.length - 1]) {
    headers.pop();
  }

  if (headers.length === 0) {
    return { headers: [], rows: [] };
  }

  // Colonne sans intitulé au milieu des autres : nommée d'après sa lettre, pour ne pas
  // confondre ses valeurs avec celles d'une autre colonne vide.
  for (let index = 0; index < headers.length; index++) {
    if (!headers[index]) headers[index] = `Colonne ${columnLetter(index + 1)}`;
  }
  assertDistinctHeaders(headers);

  // Extract data rows
  const rows: Record<string, string>[] = [];
  const cellValues: Record<string, ImportCellValue>[] = [];
  // Numéro de ligne d'origine de chaque enregistrement (les lignes vides sont
  // sautées mais comptées) : messages « Ligne N : … » des imports (A241).
  const lineNumbers: number[] = [];
  const emptyLines: number[] = [];
  for (let i = 2; i <= worksheet.rowCount; i++) {
    const row = worksheet.getRow(i);
    const record: Record<string, string> = {};
    const typed: Record<string, ImportCellValue> = {};
    let hasValue = false;

    headers.forEach((header, index) => {
      const { value, text } = readCell(row.getCell(index + 1) as ParserCell);
      record[header] = text;
      typed[header] = value;
      if (text) hasValue = true;
    });

    if (hasValue) {
      rows.push(record);
      cellValues.push(typed);
      lineNumbers.push(i);
    } else {
      emptyLines.push(i);
    }
  }
  // Seules les lignes vides AVANT la dernière ligne remplie comptent (une mise en forme peut
  // étendre la feuille bien au-delà des données).
  const lastFilled = lineNumbers.length > 0 ? lineNumbers[lineNumbers.length - 1] : 1;

  return {
    headers,
    rows,
    lineNumbers,
    emptyLines: emptyLines.filter((line) => line < lastFilled),
    cellValues,
  };
}

/**
 * Auto-detect CSV delimiter by checking which character appears most in the first line.
 */
function detectDelimiter(csv: string): string {
  const firstLine = csv.split("\n")[0] ?? "";
  const semicolons = (firstLine.match(/;/g) ?? []).length;
  const commas = (firstLine.match(/,/g) ?? []).length;
  const tabs = (firstLine.match(/\t/g) ?? []).length;

  if (tabs >= semicolons && tabs >= commas) return "\t";
  if (semicolons >= commas) return ";";
  return ",";
}
