import { NextResponse } from "next/server";
import { consumeSocietyQuota, currentDayKey, type QuotaLimits } from "@/lib/society-quota";

/**
 * Plafond quotidien de courriels envoyés par les actions des utilisateurs
 * (courriers, factures, relances manuelles, invitations, notifications…).
 * Les envois automatiques planifiés (crons) n'y sont pas soumis.
 * Protège la réputation du domaine d'envoi contre une société créée pour
 * envoyer en masse depuis la plateforme.
 */
export const EMAIL_DAILY_LIMITS: QuotaLimits = {
  trial: 30,
  STARTER: 200,
  PRO: 500,
  ENTERPRISE: 2000,
};

export function emailQuotaMessage(limit: number, trial: boolean): string {
  const scope = trial ? " pendant la période d'essai" : "";
  return `Plafond quotidien d'envoi de courriels atteint (${limit} par jour${scope}). Les envois reprendront demain ; contactez le support si vous avez besoin d'un plafond plus élevé.`;
}

/**
 * Réserve `count` envois pour la société. Retourne `null` si autorisé, sinon
 * le message d'erreur en français. Les envois réservés ne sont pas restitués
 * en cas d'échec de Resend (un échec répété reste un envoi tenté).
 */
export async function consumeEmailQuota(societyId: string, count = 1): Promise<string | null> {
  if (count <= 0) return null;
  const result = await consumeSocietyQuota({
    prefix: "quota:email",
    societyId,
    period: currentDayKey(),
    ttlSeconds: 2 * 24 * 3600,
    limits: EMAIL_DAILY_LIMITS,
    units: count,
  });
  if (result.allowed) return null;
  return emailQuotaMessage(result.limit, result.tier.trial);
}

/** Variante pour les routes API : réponse 429 si le plafond est atteint, sinon `null`. */
export async function emailQuotaResponse(societyId: string, count = 1): Promise<NextResponse | null> {
  const message = await consumeEmailQuota(societyId, count);
  if (!message) return null;
  return NextResponse.json({ error: message, code: "EMAIL_QUOTA_EXCEEDED" }, { status: 429 });
}
