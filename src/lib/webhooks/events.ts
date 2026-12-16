/**
 * Événements de webhook de l'API publique v1.
 *
 * `WEBHOOK_EVENTS` = événements RÉELLEMENT émis (souscriptibles). Toute
 * nouvelle émission ajoute son événement ici, dans `src/lib/openapi.ts`
 * (énumération `WebhookEvent`, dérivée de cette liste) et sur la page /api-docs.
 * `PLANNED_WEBHOOK_EVENTS` = événements prévus, non encore émis : refusés à la
 * souscription pour ne rien promettre qui n'arrive jamais.
 */
export const WEBHOOK_EVENTS = [
  "building.created",
  "tenant.created",
  "tenant.updated",
  "lease.created",
] as const;

export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

export const WEBHOOK_EVENT_LABELS: Record<WebhookEvent, string> = {
  "building.created": "Nouvel immeuble créé",
  "tenant.created": "Nouveau locataire ajouté",
  "tenant.updated": "Fiche locataire modifiée",
  "lease.created": "Nouveau bail créé",
};

export const PLANNED_WEBHOOK_EVENTS = [
  "invoice.created",
  "invoice.paid",
  "invoice.overdue",
  "lease.terminated",
  "payment.received",
] as const;

export function isWebhookEvent(value: string): value is WebhookEvent {
  return (WEBHOOK_EVENTS as readonly string[]).includes(value);
}
