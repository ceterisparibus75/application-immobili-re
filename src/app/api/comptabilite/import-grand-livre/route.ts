import { NextRequest, NextResponse } from "next/server";
import { requireActiveSocietyRouteContext } from "@/lib/api-society";
import ExcelJS from "exceljs";

export type ParsedEntry = {
  journalCode: string;
  entryDate: string;
  piece: string;
  label: string;
  lines: Array<{
    accountCode: string;
    accountLabel: string;
    debit: number;
    credit: number;
  }>;
  totalDebit: number;
  totalCredit: number;
  isBalanced: boolean;
};

function parseFecDate(s: string): string {
  const frenchDate = s.trim().match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (frenchDate) return `${frenchDate[3]}-${frenchDate[2]}-${frenchDate[1]}`;
  if (/^\d{8}$/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  const d = new Date(s);
  return isNaN(d.getTime()) ? new Date().toISOString().slice(0, 10) : d.toISOString().slice(0, 10);
}

function parseAmount(s: string): number {
  if (!s) return 0;
  const cleaned = s.toString().replace(/\s/g, "").replace(",", ".");
  return Math.round(parseFloat(cleaned || "0") * 100) / 100 || 0;
}

function normHeader(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function stripWrappingQuotes(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replace(/""/g, '"');
  }
  return trimmed;
}

function parseDelimitedLine(line: string, separator: string): string[] {
  const cols: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    const next = line[i + 1];

    if (char === '"' && inQuotes && next === '"') {
      current += '"';
      i++;
      continue;
    }

    if (char === '"') {
      inQuotes = !inQuotes;
      current += char;
      continue;
    }

    if (char === separator && !inQuotes) {
      cols.push(stripWrappingQuotes(current));
      current = "";
      continue;
    }

    current += char;
  }

  cols.push(stripWrappingQuotes(current));
  return cols;
}

export function decodeTextBuffer(buffer: Buffer): string {
  if (buffer.length >= 2) {
    const b0 = buffer[0];
    const b1 = buffer[1];
    if (b0 === 0xff && b1 === 0xfe) return buffer.toString("utf16le").replace(/^\uFEFF/, "");
    if (b0 === 0xfe && b1 === 0xff) {
      return new TextDecoder("utf-16be").decode(buffer).replace(/^\uFEFF/, "");
    }
  }

  const probeLength = Math.min(buffer.length, 200);
  let oddNulls = 0;
  let evenNulls = 0;
  for (let i = 0; i < probeLength; i++) {
    if (buffer[i] !== 0) continue;
    if (i % 2 === 0) evenNulls++;
    else oddNulls++;
  }
  if (oddNulls > probeLength / 4 || evenNulls > probeLength / 4) {
    return buffer.toString("utf16le").replace(/^\uFEFF/, "");
  }

  const utf8 = buffer.toString("utf8").replace(/^\uFEFF/, "");
  if (!utf8.includes("\uFFFD")) return utf8;

  return new TextDecoder("windows-1252").decode(buffer).replace(/^\uFEFF/, "");
}

export function parseFec(text: string): ParsedEntry[] {
  const lines = text.split(/\r\n|\n|\r/).map((line) => line.trim()).filter(Boolean);
  if (lines.length < 2) return [];
  const firstLine = lines[0];
  const sep = firstLine.includes("	")
    ? "	"
    : firstLine.includes("|")
      ? "|"
      : firstLine.includes(";")
        ? ";"
        : ",";
  const headers = parseDelimitedLine(firstLine, sep);
  const idx = (names: string[]) => {
    for (const n of names) {
      const i = headers.findIndex((h) => normHeader(h) === normHeader(n));
      if (i >= 0) return i;
    }
    return -1;
  };
  const iJournal = idx(["JournalCode", "CodeJournal", "Journal"]);
  const iNum = idx(["EcritureNum", "NumEcriture", "Numero"]);
  const iDate = idx(["EcritureDate", "DateEcriture", "Date", "Date écriture", "Date ecriture"]);
  const iCompte = idx(["CompteNum", "NumCompte", "Compte"]);
  const iCompteLib = idx(["CompteLib", "LibCompte", "LibelleCompte", "Libellé compte", "Libelle compte"]);
  const iLib = idx(["EcritureLib", "LibEcriture", "Libelle", "Libellé écriture", "Libelle ecriture"]);
  const iDebit = idx(["Debit", "MontantDebit", "Débit euro", "Debit euro", "Débit origine", "Debit origine"]);
  const iCredit = idx(["Credit", "MontantCredit", "Crédit euro", "Credit euro", "Crédit origine", "Credit origine"]);
  const iPiece = idx(["PieceRef", "EcritureNum", "Piece"]);
  if (iJournal < 0 || iDate < 0 || iCompte < 0) return [];
  const rawEntries = new Map<string, ParsedEntry>();
  for (let i = 1; i < lines.length; i++) {
    const cols = parseDelimitedLine(lines[i], sep);
    const journalCode = cols[iJournal] ?? "";
    const piece = iPiece >= 0 ? (cols[iPiece] ?? "") : "";
    const num = iNum >= 0 ? (cols[iNum] ?? `L${i}`) : piece || `L${i}`;
    const dateRaw = cols[iDate] ?? "";
    const compteNum = cols[iCompte] ?? "";
    const compteLib = iCompteLib >= 0 ? (cols[iCompteLib] ?? compteNum) : compteNum;
    const lib = iLib >= 0 ? (cols[iLib] ?? "") : "";
    const debit = parseAmount(iDebit >= 0 ? (cols[iDebit] ?? "0") : "0");
    const credit = parseAmount(iCredit >= 0 ? (cols[iCredit] ?? "0") : "0");
    const pieceRef = piece || num;
    if (!compteNum) continue;
    const key = `${journalCode}|${num}|${dateRaw}`;
    if (!rawEntries.has(key)) {
      rawEntries.set(key, {
        journalCode,
        entryDate: parseFecDate(dateRaw),
        piece: pieceRef,
        label: lib,
        lines: [],
        totalDebit: 0,
        totalCredit: 0,
        isBalanced: false,
      });
    }
    const entry = rawEntries.get(key)!;
    if (lib && !entry.label) entry.label = lib;
    entry.lines.push({ accountCode: compteNum, accountLabel: compteLib, debit, credit });
    entry.totalDebit = Math.round((entry.totalDebit + debit) * 100) / 100;
    entry.totalCredit = Math.round((entry.totalCredit + credit) * 100) / 100;
  }
  const result = Array.from(rawEntries.values());
  result.forEach((e) => {
    e.isBalanced = Math.abs(e.totalDebit - e.totalCredit) < 0.02;
  });
  return result;
}

export function isGrandLivreDelimitedText(text: string): boolean {
  const firstLine = text.split(/\r\n|\n|\r/).find((line) => line.trim().length > 0);
  if (!firstLine) return false;
  const separator = firstLine.includes("	")
    ? "	"
    : firstLine.includes("|")
      ? "|"
      : firstLine.includes(";")
        ? ";"
        : ",";
  const headers = parseDelimitedLine(firstLine, separator).map(normHeader);
  return (
    headers.includes("compte") &&
    headers.includes("libelle compte") &&
    (headers.includes("date ecriture") || headers.includes("date")) &&
    (headers.includes("debit euro") || headers.includes("debit origine") || headers.includes("debit")) &&
    (headers.includes("credit euro") || headers.includes("credit origine") || headers.includes("credit"))
  );
}

function findHeaderPosition(header: string, label: string): number {
  return normHeader(header).indexOf(normHeader(label));
}

function sliceColumn(line: string, start: number, end: number | undefined): string {
  if (start < 0) return "";
  return line.slice(start, end).trim();
}

function roundAmount(value: number): number {
  return Math.round(value * 100) / 100;
}

function isGrandLivreAccountCode(value: string): boolean {
  return /^[A-Z0-9][A-Z0-9 ._/-]{1,}$/i.test(value.trim());
}

function getFixedWidthColumns(header: string): Array<{ key: string; start: number; end?: number }> | null {
  const definitions = [
    ["accountCode", "Compte"],
    ["accountLabel", "Libellé compte"],
    ["journalCode", "Journal"],
    ["entryDate", "Date écriture"],
    ["piece", "Pièce"],
    ["label", "Libellé écriture"],
    ["debitOrigine", "Débit origine"],
    ["creditOrigine", "Crédit origine"],
    ["debit", "Débit euro"],
    ["credit", "Crédit euro"],
    ["lettrage", "Lettrage N"],
  ] as const;

  const positions = definitions
    .map(([key, label]) => ({ key, start: findHeaderPosition(header, label) }))
    .filter((column) => column.start >= 0)
    .sort((a, b) => a.start - b.start);

  const required = ["accountCode", "accountLabel", "journalCode", "entryDate", "label", "debit", "credit"];
  if (!required.every((key) => positions.some((column) => column.key === key))) return null;

  return positions.map((column, index) => ({
    ...column,
    end: positions[index + 1]?.start,
  }));
}

export function parseGrandLivreText(text: string): ParsedEntry[] {
  const lines = text.split(/\r\n|\n|\r/).filter((line) => line.trim().length > 0);
  const headerIndex = lines.findIndex((line) => {
    const normalized = normHeader(line);
    return normalized.includes("compte") && normalized.includes("libelle compte") && normalized.includes("date ecriture");
  });
  if (headerIndex < 0) return [];

  const columns = getFixedWidthColumns(lines[headerIndex]);
  if (!columns) return [];

  const column = (key: string) => columns.find((candidate) => candidate.key === key);
  const rawEntries = new Map<string, ParsedEntry>();

  for (let i = headerIndex + 1; i < lines.length; i++) {
    const line = lines[i];
    const get = (key: string) => {
      const col = column(key);
      return col ? sliceColumn(line, col.start, col.end) : "";
    };

    const accountCode = get("accountCode").trim();
    if (!isGrandLivreAccountCode(accountCode)) continue;

    const accountLabel = get("accountLabel") || accountCode;
    const journalCode = get("journalCode") || "OD";
    const entryDate = parseFecDate(get("entryDate"));
    const piece = get("piece");
    const label = get("label") || piece || `Ligne ${i}`;
    const debit = parseAmount(get("debit"));
    const credit = parseAmount(get("credit"));
    if (debit === 0 && credit === 0) continue;

    const isOpeningBalanceWithoutPiece = journalCode.toUpperCase().trim() === "AN" && !piece;
    const entryKey = isOpeningBalanceWithoutPiece
      ? `${journalCode}|${entryDate}|${accountCode}|${i}`
      : `${journalCode}|${entryDate}|${piece || label}`;
    if (!rawEntries.has(entryKey)) {
      rawEntries.set(entryKey, {
        journalCode,
        entryDate,
        piece: piece || (isOpeningBalanceWithoutPiece ? `${journalCode}-${entryDate}-${accountCode}` : `${journalCode}-${entryDate}`),
        label,
        lines: [],
        totalDebit: 0,
        totalCredit: 0,
        isBalanced: false,
      });
    }

    const entry = rawEntries.get(entryKey)!;
    entry.lines.push({ accountCode, accountLabel, debit, credit });
    entry.totalDebit = roundAmount(entry.totalDebit + debit);
    entry.totalCredit = roundAmount(entry.totalCredit + credit);
  }

  const result = Array.from(rawEntries.values());
  result.forEach((entry) => {
    entry.isBalanced = Math.abs(entry.totalDebit - entry.totalCredit) < 0.02;
  });
  return result;
}

async function parseExcel(arrayBuffer: ArrayBuffer): Promise<ParsedEntry[]> {
  const wb = new ExcelJS.Workbook();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await (wb.xlsx.load as any)(Buffer.from(arrayBuffer));
  const ws = wb.worksheets[0];
  if (!ws) return [];
  let headerRow = 1;
  const headerCols: Record<string, number> = {};
  const COL_PATTERNS: Record<string, string[]> = {
    date: ["date", "date comptable", "date ecriture", "datecomptable"],
    journal: ["journal", "code journal", "codejournal", "jnl"],
    piece: ["piece", "no piece", "n piece", "ref", "ecriture num", "ecriturenum"],
    label: ["libelle", "label", "description", "designation"],
    account: ["compte", "no compte", "comptenum", "compte general"],
    debit: ["debit", "montant debit"],
    credit: ["credit", "montant credit"],
  };
  ws.eachRow((row, rowNumber) => {
    if (Object.keys(headerCols).length >= 4) return;
    let matchCount = 0;
    row.eachCell((cell, colNumber) => {
      const val = normHeader(String(cell.value ?? ""));
      for (const [key, patterns] of Object.entries(COL_PATTERNS)) {
        if (!headerCols[key] && patterns.includes(val)) {
          headerCols[key] = colNumber;
          matchCount++;
        }
      }
    });
    if (matchCount >= 4) headerRow = rowNumber;
  });
  if (!headerCols.account) return [];
  const rawEntries = new Map<string, ParsedEntry>();
  let rowIndex = 0;
  ws.eachRow((row, rowNumber) => {
    if (rowNumber <= headerRow) return;
    const getVal = (key: string) => {
      const col = headerCols[key];
      if (!col) return "";
      const cell = row.getCell(col);
      if (cell.value === null || cell.value === undefined) return "";
      return String(cell.value).trim();
    };
    const accountCode = getVal("account");
    if (!accountCode || !/^\d/.test(accountCode)) return;
    rowIndex++;
    let isoDate = new Date().toISOString().slice(0, 10);
    const col = headerCols["date"];
    if (col) {
      const cell = row.getCell(col);
      if (cell.value instanceof Date) {
        isoDate = cell.value.toISOString().slice(0, 10);
      } else if (cell.value) {
        isoDate = parseFecDate(
          String(cell.value).replace(/\//g, "").replace(/-/g, "").slice(0, 8)
        );
      }
    }
    const journalCode = getVal("journal") || "OD";
    const piece = getVal("piece") || `L${rowIndex}`;
    const label = getVal("label") || `Ecriture ${rowIndex}`;
    const debit = parseAmount(getVal("debit"));
    const credit = parseAmount(getVal("credit"));
    const key = `${journalCode}|${piece}|${isoDate}`;
    if (!rawEntries.has(key)) {
      rawEntries.set(key, {
        journalCode,
        entryDate: isoDate,
        piece,
        label,
        lines: [],
        totalDebit: 0,
        totalCredit: 0,
        isBalanced: false,
      });
    }
    const entry = rawEntries.get(key)!;
    entry.lines.push({ accountCode, accountLabel: accountCode, debit, credit });
    entry.totalDebit = Math.round((entry.totalDebit + debit) * 100) / 100;
    entry.totalCredit = Math.round((entry.totalCredit + credit) * 100) / 100;
  });
  const result = Array.from(rawEntries.values());
  result.forEach((e) => {
    e.isBalanced = Math.abs(e.totalDebit - e.totalCredit) < 0.02;
  });
  return result;
}

/** Taille maximale du fichier importé (10 Mo). */
const MAX_IMPORT_FILE_SIZE = 10 * 1024 * 1024;
const FILE_TOO_LARGE_MESSAGE = "Fichier trop volumineux (10 Mo maximum)";

function isDeclaredBodyTooLarge(req: NextRequest): boolean {
  const declared = Number(req.headers.get("content-length") ?? "0");
  // Marge pour l'enveloppe multipart.
  return Number.isFinite(declared) && declared > MAX_IMPORT_FILE_SIZE + 64 * 1024;
}

export async function POST(req: NextRequest) {
  try {
    const context = await requireActiveSocietyRouteContext({ minRole: "COMPTABLE" });
    if (context instanceof NextResponse) return context;
    if (isDeclaredBodyTooLarge(req)) {
      return NextResponse.json(
        { error: { code: "FILE_TOO_LARGE", message: FILE_TOO_LARGE_MESSAGE } },
        { status: 413 }
      );
    }
    const formData = await req.formData();
    const file = formData.get("file") as File | null;
    if (!file) {
      return NextResponse.json(
        { error: { code: "NO_FILE", message: "Aucun fichier fourni" } },
        { status: 400 }
      );
    }
    if (file.size > MAX_IMPORT_FILE_SIZE) {
      return NextResponse.json(
        { error: { code: "FILE_TOO_LARGE", message: FILE_TOO_LARGE_MESSAGE } },
        { status: 413 }
      );
    }
    const filename = file.name.toLowerCase();
    const fileArrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(fileArrayBuffer);
    let entries: ParsedEntry[] = [];
    let source: string;
    if (
      filename.endsWith(".xlsx") ||
      filename.endsWith(".xls") ||
      filename.endsWith(".ods")
    ) {
      entries = await parseExcel(fileArrayBuffer);
      source = entries.length > 0 ? "grand_livre" : "unknown";
    } else {
      const text = decodeTextBuffer(buffer);
      if (isGrandLivreDelimitedText(text)) {
        entries = parseFec(text);
        source = entries.length > 0 ? "grand_livre" : "unknown";
      } else {
        entries = parseGrandLivreText(text);
        source = entries.length > 0 ? "grand_livre" : "unknown";
      }
      if (source === "unknown") {
        return NextResponse.json(
          {
            error: {
              code: "PARSE_ERROR",
              message:
                "Format non reconnu. Utilisez un export Grand Livre texte/CSV ou Excel (.xlsx).",
            },
          },
          { status: 400 }
        );
      }
    }
    return NextResponse.json({ entries, source, total: entries.length });
  } catch (error) {
    console.error("[import-grand-livre]", error);
    return NextResponse.json(
      { error: { code: "INTERNAL", message: "Erreur lors de l'analyse du fichier" } },
      { status: 500 }
    );
  }
}
