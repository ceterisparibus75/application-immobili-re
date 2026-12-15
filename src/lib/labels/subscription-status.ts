import type { SubscriptionStatus } from "@/generated/prisma/client";
import type { StatusTone } from "./status-tone";

/**
 * Libellés et tons du statut d'abonnement (Stripe) — source unique : page Abonnement et
 * supervision. Le 15/12/2026, « Annulé » (Abonnement) et « Essai » (supervision) sont
 * unifiés en « Résilié » et « Essai gratuit ».
 */
export const SUBSCRIPTION_STATUS_LABELS: Record<SubscriptionStatus, string> = {
  TRIALING: "Essai gratuit",
  ACTIVE: "Actif",
  PAST_DUE: "Paiement en retard",
  CANCELED: "Résilié",
  UNPAID: "Impayé",
  INCOMPLETE: "Incomplet",
};

export const SUBSCRIPTION_STATUS_TONES: Record<SubscriptionStatus, StatusTone> = {
  TRIALING: "info",
  ACTIVE: "success",
  PAST_DUE: "danger",
  CANCELED: "neutral",
  UNPAID: "danger",
  INCOMPLETE: "neutral",
};
