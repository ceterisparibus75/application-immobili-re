import { NextRequest, NextResponse } from "next/server";
import { requireActiveSocietyRouteContext } from "@/lib/api-society";
import { buildRevisionLetterDataWithLogo, loadRevisionLetterRecord } from "@/lib/revision-letter-server";
import { renderRevisionLetterPdf, revisionLetterFileName } from "@/lib/revision-letter-pdf";

export const maxDuration = 30;

/**
 * GET /api/rent-revisions/[id]/letter — courrier de révision PDF (M8),
 * généré à la volée pour la société active. `?dl=1` force le téléchargement.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const context = await requireActiveSocietyRouteContext({ minRole: "LECTURE" });
    if (context instanceof NextResponse) return context;

    const { id } = await params;
    const revision = await loadRevisionLetterRecord(context.societyId, id);
    if (!revision) {
      return NextResponse.json({ error: { code: "NOT_FOUND", message: "Révision introuvable" } }, { status: 404 });
    }
    if (revision.status === "REJETEE" || revision.status === "RENONCEE") {
      return NextResponse.json(
        { error: { code: "INVALID_STATUS", message: "Révision abandonnée : aucun courrier à produire" } },
        { status: 400 },
      );
    }

    const letter = await buildRevisionLetterDataWithLogo(revision);
    const buffer = await renderRevisionLetterPdf(letter);
    const fileName = revisionLetterFileName(letter);
    const disposition = req.nextUrl.searchParams.get("dl") === "1" ? "attachment" : "inline";

    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `${disposition}; filename="${fileName}"`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (error) {
    console.error("[rent-revisions/letter]", error);
    return NextResponse.json({ error: { code: "PDF_ERROR", message: "Erreur lors de la génération du courrier" } }, { status: 500 });
  }
}
