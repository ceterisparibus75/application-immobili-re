import { NextResponse } from "next/server";
import { PLANS } from "@/lib/stripe";
import { consumeSocietyQuota, currentMonthKey, type QuotaLimits } from "@/lib/society-quota";
import { AI_DISABLED_CODE, AI_DISABLED_MESSAGE, isSocietyAiEnabled } from "@/lib/society-ai";

/**
 * Quota mensuel d'opérations IA par société (chaque analyse, génération,
 * message d'assistant… compte pour une opération). Protège contre l'abus de
 * coût : toute inscription crée une société en essai capable d'appeler Claude.
 */
export const AI_MONTHLY_LIMITS: QuotaLimits = {
  trial: 30,
  STARTER: 150,
  PRO: 500,
  ENTERPRISE: 2000,
};

export class AiQuotaExceededError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiQuotaExceededError";
  }
}

export function aiQuotaMessage(limit: number, trial: boolean, planName: string): string {
  const scope = trial ? "pendant la période d'essai" : `du plan ${planName}`;
  return `Quota mensuel d'opérations d'intelligence artificielle atteint (${limit} ${scope}). Il sera rétabli le 1er du mois prochain ; passez au plan supérieur pour l'augmenter.`;
}

/**
 * Consomme une (ou plusieurs) opération(s) IA. Retourne `null` si autorisé,
 * sinon le message d'erreur en français à afficher. Refuse d'abord si l'IA est
 * désactivée pour la société (`AI_DISABLED_MESSAGE`, aucune opération décomptée).
 */
export async function consumeAiQuota(societyId: string, units = 1): Promise<string | null> {
  if (!(await isSocietyAiEnabled(societyId))) return AI_DISABLED_MESSAGE;
  const result = await consumeSocietyQuota({
    prefix: "quota:ai",
    societyId,
    period: currentMonthKey(),
    ttlSeconds: 35 * 24 * 3600,
    limits: AI_MONTHLY_LIMITS,
    units,
  });
  if (result.allowed) return null;
  return aiQuotaMessage(result.limit, result.tier.trial, PLANS[result.tier.planId].name);
}

/** Variante qui lève `AiQuotaExceededError` (actions serveur). */
export async function assertAiQuota(societyId: string, units = 1): Promise<void> {
  const message = await consumeAiQuota(societyId, units);
  if (message) throw new AiQuotaExceededError(message);
}

/** Variante pour les routes API : réponse 429 si le quota est atteint, sinon `null`. */
export async function aiQuotaResponse(societyId: string, units = 1): Promise<NextResponse | null> {
  const message = await consumeAiQuota(societyId, units);
  if (!message) return null;
  if (message === AI_DISABLED_MESSAGE) {
    return NextResponse.json({ error: message, code: AI_DISABLED_CODE }, { status: 403 });
  }
  return NextResponse.json({ error: message, code: "AI_QUOTA_EXCEEDED" }, { status: 429 });
}
