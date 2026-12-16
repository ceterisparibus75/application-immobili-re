/**
 * Événements de webhook de l'API publique v1.
 *
 * `WEBHOOK_EVENTS` = événements RÉELLEMENT émis (souscriptibles). Toute
 * nouvelle émission ajoute son événement ici, dans `src/lib/openapi.ts`
 * (énumération `WebhookEvent`, dérivée de cette liste) et sur la page /api-docs.
 * Un événement inconnu est refusé à la souscription.
 *
 * Émission : `emitWebhookEvent` / `emitWebhookEvents` (`./delivery.ts`) ;
 * événements métier de facturation, d'encaissement et de résiliation :
 * `./business-events.ts` (toujours APRÈS la transaction réussie).
 */
export const WEBHOOK_EVENTS = [
  "building.created",
  "tenant.created",
  "tenant.updated",
  "lease.created",
  "lease.terminated",
  "invoice.created",
  "invoice.paid",
  "invoice.overdue",
  "payment.received",
] as const;

export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

export const WEBHOOK_EVENT_LABELS: Record<WebhookEvent, string> = {
  "building.created": "Nouvel immeuble créé",
  "tenant.created": "Nouveau locataire ajouté",
  "tenant.updated": "Fiche locataire modifiée",
  "lease.created": "Nouveau bail créé",
  "lease.terminated": "Bail résilié (sortie effective du locataire)",
  "invoice.created": "Facture émise (validée et numérotée)",
  "invoice.paid": "Facture entièrement réglée",
  "invoice.overdue": "Facture passée en retard",
  "payment.received": "Règlement enregistré",
};

export function isWebhookEvent(value: string): value is WebhookEvent {
  return (WEBHOOK_EVENTS as readonly string[]).includes(value);
}

/**
 * Essais de livraison échoués d'affilée avant désactivation automatique : 15,
 * soit au moins 2 à 3 événements épuisant leurs 6 essais (≈ 15 h chacun), ou
 * un flux régulier d'événements en échec pendant plusieurs heures. Une panne
 * courte ne suffit pas ; un seul succès remet le compteur à zéro.
 */
export const WEBHOOK_DISABLE_THRESHOLD = 15;
/** Motifs de désactivation (`Webhook.disabledReason`). */
export const WEBHOOK_AUTO_DISABLED_REASON = "AUTO_FAILURES";
export const WEBHOOK_MANUAL_DISABLED_REASON = "MANUAL";
