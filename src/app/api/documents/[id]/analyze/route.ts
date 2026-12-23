import { NextRequest, NextResponse } from "next/server";
import { requireActiveSocietyRouteContext } from "@/lib/api-society";
import { ForbiddenError } from "@/lib/permissions";
import {
  DOCUMENT_AI_READING_FAILED,
  recordDocumentAiReadingFailure,
  runDocumentAiReading,
} from "@/lib/document-ai-reading";

export const maxDuration = 60;

/**
 * Lecture IA d'un document. Appel interne (dépôt, tâche `/api/cron/ai-retry`)
 * via `x-cron-secret`, ou appel utilisateur authentifié (GESTIONNAIRE minimum).
 * Chaque échec incrémente `aiRetryCount`, un succès le remet à 0
 * (`src/lib/document-ai-reading.ts`).
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  let documentId: string | null = null;
  try {
    const cronHeader = req.headers.get("x-cron-secret");
    const { verifyCronSecret } = await import("@/lib/cron-auth");
    const isInternal = verifyCronSecret(cronHeader);

    let societyId: string | undefined;
    if (!isInternal) {
      const context = await requireActiveSocietyRouteContext({ access: { module: "documents", permission: "write" }, minRole: "GESTIONNAIRE" });
      if (context instanceof NextResponse) return context;
      societyId = context.societyId;
    }

    const { id } = await params;
    documentId = id;

    const result = await runDocumentAiReading(id, societyId, { skipIfRead: isInternal, skipIfSuperseded: isInternal });
    if (!result.ok) {
      return NextResponse.json(
        result.code ? { error: result.error, code: result.code } : { error: result.error },
        { status: result.status }
      );
    }
    // Appel interne : rien à renvoyer d'autre que l'issue (revue R15).
    if (isInternal) return NextResponse.json({ success: true });
    return NextResponse.json({ success: true, summary: result.summary, tags: result.tags, metadata: result.metadata });
  } catch (error) {
    if (error instanceof ForbiddenError)
      return NextResponse.json({ error: error.message }, { status: 403 });
    console.error("[analyze-document]", error);
    if (documentId) await recordDocumentAiReadingFailure(documentId);
    return NextResponse.json({ error: DOCUMENT_AI_READING_FAILED }, { status: 500 });
  }
}
