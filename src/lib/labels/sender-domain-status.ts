import type { SenderStatus } from "@/actions/society-sender";
import type { StatusTone } from "./status-tone";

/**
 * Domaine et adresse d'envoi personnalisés (Réglages › Facturation, carte « Adresse
 * expéditrice personnalisée ») : statut du domaine chez Resend et de chaque
 * enregistrement DNS à poser.
 */
export const SENDER_STATUS_LABELS: Record<SenderStatus, string> = {
  not_configured: "Non configuré",
  not_started: "En attente DNS",
  pending: "Vérification en cours",
  verified: "Vérifié",
  failed: "Échec",
  temporary_failure: "Erreur temporaire",
};

export const SENDER_STATUS_TONES: Record<SenderStatus, StatusTone> = {
  not_configured: "neutral",
  not_started: "warning",
  pending: "info",
  verified: "success",
  failed: "danger",
  temporary_failure: "danger",
};

export const SENDER_STATUS_DESCRIPTIONS: Record<SenderStatus, string> = {
  not_configured: "Les emails partent depuis noreply@mygestia.immo.",
  not_started: "Ajoutez les enregistrements DNS ci-dessous chez votre registrar.",
  pending: "Resend propage la vérification. Cela peut prendre jusqu'à 72 h.",
  verified: "Vos emails partent depuis votre propre adresse.",
  failed: "Les enregistrements DNS ne sont pas valides. Vérifiez la copie exacte des valeurs chez votre registrar.",
  temporary_failure: "Resend n'a pas pu joindre votre DNS. Réessayez dans quelques minutes.",
};

/** Statut d'un enregistrement DNS renvoyé par Resend (chaîne ; une valeur inconnue s'affiche telle quelle). */
export type SenderDnsRecordStatus = "not_started" | "pending" | "verified" | "failed" | "temporary_failure";

export const SENDER_DNS_RECORD_STATUS_LABELS: Record<SenderDnsRecordStatus, string> = {
  not_started: "En attente",
  pending: "Vérification en cours",
  verified: "Vérifié",
  failed: "Invalide",
  temporary_failure: "Erreur temporaire",
};

export const SENDER_DNS_RECORD_STATUS_TONES: Record<SenderDnsRecordStatus, StatusTone> = {
  not_started: "warning",
  pending: "info",
  verified: "success",
  failed: "danger",
  temporary_failure: "danger",
};
