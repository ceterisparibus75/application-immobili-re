import type { StripeConnectStatus } from "@/actions/tenant-payment";
import type { StatusTone } from "./status-tone";

/** Paiement en ligne des locataires par Stripe Connect (Réglages › Facturation). */
export const STRIPE_CONNECT_STATUS_LABELS: Record<StripeConnectStatus, string> = {
  not_configured: "Non disponible",
  not_connected: "Non connecté",
  pending: "Configuration Stripe à finaliser",
  active: "Actif",
  disabled: "Désactivé",
};

export const STRIPE_CONNECT_STATUS_TONES: Record<StripeConnectStatus, StatusTone> = {
  not_configured: "neutral",
  not_connected: "neutral",
  pending: "warning",
  active: "success",
  disabled: "danger",
};

export const STRIPE_CONNECT_STATUS_DESCRIPTIONS: Record<StripeConnectStatus, string> = {
  not_configured: "Le service Stripe Connect n'est pas configuré côté serveur. Contactez le support.",
  not_connected: "Vous ne proposez pas encore le paiement en ligne à vos locataires.",
  pending:
    "Compte connecté mais Stripe attend des informations complémentaires (KYC, IBAN). Terminez le paramétrage depuis votre dashboard Stripe.",
  active: "Vos locataires peuvent payer par carte. Les fonds arrivent directement sur votre compte Stripe.",
  disabled: "Stripe a suspendu les paiements sur ce compte. Vérifiez les notifications dans votre dashboard.",
};
