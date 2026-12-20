/**
 * Lecture IA d'un document déposé (résumé, tags, métadonnées), partagée par la
 * route `POST /api/documents/<id>/analyze` (dépôt, tâche horaire, bouton de la
 * fiche) et l'action « Relancer la lecture » (`relaunchDocumentAiReading`).
 * Tient le compteur d'essais (`src/lib/document-ai-retry.ts`) : échec → +1,
 * succès → 0. Aucun échec ne laisse le document « pending » (audit A66) : quota
 * IA atteint ou stockage indisponible → « error » daté, sans essai compté.
 */
import { isBankDocument, bankMetadata } from "@/lib/bank-document";
import { maskIbansInJson, maskIbansInText } from "@/lib/iban-text-mask";
import { createClient } from "@supabase/supabase-js";
import { prisma } from "@/lib/prisma";
import { env } from "@/lib/env";
import { analyzeDocument } from "@/lib/document-ai";
import { consumeAiQuota } from "@/lib/ai-quota";
import { AI_DISABLED_CODE, AI_DISABLED_MESSAGE } from "@/lib/society-ai";
import { aiReadingDeferredData, aiReadingFailureData, aiReadingResetData, DOCUMENT_AI_READABLE_WHERE } from "@/lib/document-ai-retry";

export const DOCUMENT_AI_READING_FAILED = "Erreur lors de l analyse";

export type DocumentAiReadingResult =
  | { ok: true; summary: string; tags: string[]; metadata: unknown }
  | { ok: false; status: 400 | 403 | 404 | 409 | 429 | 500; error: string; code?: string };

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

/** Enregistre un échec qui ne tient pas au fichier (compteur inchangé). N'échoue jamais. */
export async function recordDocumentAiReadingDeferred(documentId: string): Promise<void> {
  try {
    await prisma.document.update({ where: { id: documentId }, data: aiReadingDeferredData() });
  } catch {
    /* document supprimé entre-temps */
  }
}

/**
 * Lit le document `documentId` (restreint à `societyId` si fourni : appel
 * utilisateur). Le quota IA mensuel de la société est consommé avant la lecture.
 */
export async function runDocumentAiReading(
  documentId: string,
  societyId?: string,
  options: {
    /** Appel interne (dépôt, tâche horaire) : un document déjà lu n'est pas relu (revue R15). */
    skipIfRead?: boolean;
    /**
     * Appel interne : une version remplacée par une plus récente n'est pas lue
     * (décision « Dernière version seule » du 17/12/2026), sans quota consommé. La
     * demande manuelle (« Analyser la version N ») reste possible.
     */
    skipIfSuperseded?: boolean;
  } = {},
): Promise<DocumentAiReadingResult> {
  const doc = await prisma.document.findFirst({
    // Jamais de lecture payée pour un document supprimé, ni pour une version dont
    // le document d'origine est supprimé (revue R15).
    where: { id: documentId, ...(societyId ? { societyId } : {}), ...DOCUMENT_AI_READABLE_WHERE },
    select: { id: true, societyId: true, ...bankMetadata, parentDocument: { select: bankMetadata }, versions: { select: bankMetadata }, mimeType: true, aiStatus: true, versionOf: true, versionNumber: true },
  });
  if (!doc) return { ok: false, status: 404, error: "Document introuvable" };
  if (isBankDocument(doc)) {
    await prisma.document.updateMany({ where: { id: doc.id, aiStatus: { in: ["pending", "error"] } }, data: { aiStatus: null } });
    return { ok: false, status: 403, error: "Analyse IA désactivée pour les pièces bancaires." };
  }
  if (options.skipIfRead && doc.aiStatus === "done") {
    return { ok: false, status: 409, error: "Document déjà lu", code: "ALREADY_READ" };
  }
  if (options.skipIfSuperseded) {
    const newer = await prisma.document.count({
      where: {
        versionOf: doc.versionOf ?? doc.id,
        id: { not: doc.id },
        deletedAt: null,
        versionNumber: { gt: doc.versionNumber },
      },
    });
    if (newer > 0) {
      // Lecture programmée au dépôt, rattrapée par une version plus récente : la
      // version ne reste pas « en cours » (bouton « Analyser la version N » proposé).
      await prisma.document.updateMany({ where: { id: doc.id, aiStatus: "pending" }, data: { aiStatus: null } });
      return { ok: false, status: 409, error: "Version remplacée par une version plus récente", code: "SUPERSEDED" };
    }
  }
  if (!doc.storagePath) {
    await recordDocumentAiReadingFailure(doc.id);
    return { ok: false, status: 400, error: "Chemin fichier manquant" };
  }

  const supabase = getSupabase();
  if (!supabase) {
    await recordDocumentAiReadingDeferred(doc.id);
    return { ok: false, status: 500, error: "Stockage non configuré" };
  }

  const quotaMessage = await consumeAiQuota(doc.societyId);
  if (quotaMessage === AI_DISABLED_MESSAGE) {
    // IA désactivée pour la société : le document reste sans lecture, ni erreur ni
    // nouvel essai horaire (la reprise ne sélectionne que « error » et « pending »).
    await prisma.document.updateMany({ where: { id: doc.id, aiStatus: { in: ["pending", "error"] } }, data: { aiStatus: null } });
    return { ok: false, status: 403, error: quotaMessage, code: AI_DISABLED_CODE };
  }
  if (quotaMessage) {
    await recordDocumentAiReadingDeferred(doc.id);
    return { ok: false, status: 429, error: quotaMessage, code: "AI_QUOTA_EXCEEDED" };
  }

  // Marquer comme en cours
  await prisma.document.update({ where: { id: doc.id }, data: { aiStatus: "pending" } });

  try {
    const bucket = env.SUPABASE_STORAGE_BUCKET ?? "documents";
    const { data: blob, error: dlError } = await supabase.storage.from(bucket).download(doc.storagePath);
    if (dlError || !blob) throw new Error("Impossible de télécharger le fichier: " + (dlError?.message ?? "inconnu"));

    const fileBuffer = Buffer.from(await blob.arrayBuffer());
    const mimeType = doc.mimeType ?? "application/pdf";
    const raw = await analyzeDocument(fileBuffer, mimeType, doc.category ?? null);
    // IBAN masqués dans la lecture de l'IA comme dans le texte extrait (revue du 20/12/2026).
    const summary = maskIbansInText(raw.summary);
    const tags = raw.tags.map((tag) => maskIbansInText(tag));
    const metadata = maskIbansInJson(raw.metadata);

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
