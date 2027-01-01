/**
 * Niveau d'urgence des notifications : règle unique de la cloche (filtres Urgent / Actions /
 * Info, cloche rouge), de la page /notifications et de la lecture serveur des alertes
 * urgentes (`/api/notifications` → `urgent`, `meta.urgentUnreadCount`). Audit A499 :
 * la cloche filtrait ses 20 premiers éléments, et un rejet SEPA en 21e position
 * n'apparaissait pas sous « Urgent » ; le serveur renvoie désormais les alertes urgentes
 * à part, selon cette même table.
 *
 * Module sans dépendance serveur : importable par les composants clients et les routes.
 */

import type { NotificationType } from "@/generated/prisma/client";

export type NotificationUrgency = "urgent" | "action" | "info";

export const NOTIFICATION_URGENCY: Record<NotificationType, NotificationUrgency> = {
  WORK_ITEM_ASSIGNED: "action",
  INVOICE_OVERDUE: "urgent",
  SEPA_PAYMENT_FAILED: "urgent",
  BAIL_EXPIRING: "action",
  DIAGNOSTIC_EXPIRING: "action",
  INSURANCE_EXPIRING: "action",
  RENT_REVISION: "action",
  BANK_CONSENT_EXPIRING: "action",
  DOCUMENT_RECEIVED: "action",
  WEBHOOK_DISABLED: "action",
  PAYMENT_RECEIVED: "info",
  MAINTENANCE_COMPLETED: "info",
  DOCUMENT_SIGNED: "info",
  SEPA_PAYMENT_CONFIRMED: "info",
  TICKET_CREATED: "info",
  TICKET_REPLY: "info",
  TICKET_STATUS_CHANGED: "info",
};

/** Niveau d'un type ; un type inconnu (valeur d'enum plus récente que ce code) vaut « info ». */
export function notificationUrgency(type: string): NotificationUrgency {
  return (NOTIFICATION_URGENCY as Record<string, NotificationUrgency | undefined>)[type] ?? "info";
}

/** Types classés « urgent » (filtre de la requête serveur des alertes urgentes). */
export const URGENT_NOTIFICATION_TYPES: NotificationType[] = (
  Object.keys(NOTIFICATION_URGENCY) as NotificationType[]
).filter((type) => NOTIFICATION_URGENCY[type] === "urgent");

/**
 * Ordre d'affichage unique : la plus récente d'abord, l'identifiant départage deux
 * notifications créées au même instant (même couple que le curseur du flux temps réel).
 */
export function compareNotificationsDesc(
  a: { id: string; createdAt: Date | string },
  b: { id: string; createdAt: Date | string },
): number {
  const diff = new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
  if (diff !== 0) return diff;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}
