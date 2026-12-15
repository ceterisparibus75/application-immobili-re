/**
 * Lecture IA d'un document déposé (résumé, tags, métadonnées), partagée par la
 * route `POST /api/documents/<id>/analyze` (dépôt, tâche horaire, bouton de la
 * fiche) et l'action « Relancer la lecture » (`relaunchDocumentAiReading`).
 * Tient le compteur d'essais (`src/lib/document-ai-retry.ts`) : échec → +1,
 * succès → 0.
 */
import { createClient } from "@supabase/supabase-js";
import { prisma } from "@/lib/prisma";
import { env } from "@/lib/env";
import { analyzeDocument } from "@/lib/document-ai";
import { consumeAiQuota } from "@/lib/ai-quota";
import { aiReadingFailureData, aiReadingResetData } from "@/lib/document-ai-retry";

export const DOCUMENT_AI_READING_FAILED = "Erreur lors de l analyse";

export type DocumentAiReadingResult =
  | { ok: true; summary: string; tags: string[]; metadata: unknown }
  | { ok: false; status: 400 | 404 | 429 | 500; error: string; code?: string };

function getSupabase() {
  if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return null;
  return createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
}

/** Enregistre un échec de lecture (compteur +1). N'échoue jamais. */
export async function recordDocumentAiReadingFailure(documentId: string): Promise<void> {
  try {
    await prisma.document.update({ where: { id: documentId }, data: aiReadingFailureData() });
  } catch {
    /* document supprimé entre-temps : rien à compter */
  }
}

/**
 * Lit le document `documentId` (restreint à `societyId` si fourni : appel
 * utilisateur). Le quota IA mensuel de la société est consommé avant la lecture.
 */
export async function runDocumentAiReading(documentId: string, societyId?: string): Promise<DocumentAiReadingResult> {
  const doc = await prisma.document.findFirst({
    where: { id: documentId, ...(societyId ? { societyId } : {}) },
    select: { id: true, societyId: true, storagePath: true, mimeType: true, category: true },
  });
  if (!doc) return { ok: false, status: 404, error: "Document introuvable" };
  if (!doc.storagePath) return { ok: false, status: 400, error: "Chemin fichier manquant" };

  const quotaMessage = await consumeAiQuota(doc.societyId);
  if (quotaMessage) return { ok: false, status: 429, error: quotaMessage, code: "AI_QUOTA_EXCEEDED" };

  // Marquer comme en cours
  await prisma.document.update({ where: { id: doc.id }, data: { aiStatus: "pending" } });

  const supabase = getSupabase();
  if (!supabase) return { ok: false, status: 500, error: "Stockage non configuré" };

  try {
    const bucket = env.SUPABASE_STORAGE_BUCKET ?? "documents";
    const { data: blob, error: dlError } = await supabase.storage.from(bucket).download(doc.storagePath);
    if (dlError || !blob) throw new Error("Impossible de télécharger le fichier: " + (dlError?.message ?? "inconnu"));

    const fileBuffer = Buffer.from(await blob.arrayBuffer());
    const mimeType = doc.mimeType ?? "application/pdf";
    const { summary, tags, metadata } = await analyzeDocument(fileBuffer, mimeType, doc.category ?? null);

    await prisma.document.update({
      where: { id: doc.id },
      data: {
        aiSummary: summary,
        aiTags: tags,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        aiMetadata: metadata as any,
        aiAnalyzedAt: new Date(),
        aiStatus: "done",
        ...aiReadingResetData(),
      },
    });
    return { ok: true, summary, tags, metadata };
  } catch (error) {
    console.error("[analyze-document]", error);
    await recordDocumentAiReadingFailure(doc.id);
    return { ok: false, status: 500, error: DOCUMENT_AI_READING_FAILED };
  }
}
