import { NextRequest, NextResponse } from "next/server";
import { requireActiveSocietyRouteContext } from "@/lib/api-society";
import { decodeTextBuffer, parseFec, isGrandLivreDelimitedText, parseGrandLivreText, parseExcel, type ParsedEntry } from "@/lib/grand-livre-parse";

const MAX_IMPORT_FILE_SIZE = 10 * 1024 * 1024;
const FILE_TOO_LARGE_MESSAGE = "Fichier trop volumineux (10 Mo maximum)";

function isDeclaredBodyTooLarge(req: NextRequest): boolean {
  const declared = Number(req.headers.get("content-length") ?? "0");
  // Marge pour l'enveloppe multipart.
  return Number.isFinite(declared) && declared > MAX_IMPORT_FILE_SIZE + 64 * 1024;
}

export async function POST(req: NextRequest) {
  try {
    const context = await requireActiveSocietyRouteContext({ access: { module: "comptabilite", permission: "write" }, minRole: "COMPTABLE" });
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
