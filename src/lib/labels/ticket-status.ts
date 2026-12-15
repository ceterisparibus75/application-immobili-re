import type { TicketPriority, TicketStatus } from "@/generated/prisma/client";
import type { StatusTone } from "./status-tone";

/** Libellés et tons des tickets locataires — application (gestionnaire) et portail locataire. */
export const TICKET_STATUS_LABELS: Record<TicketStatus, string> = {
  OUVERT: "Ouvert",
  EN_COURS: "En cours",
  EN_ATTENTE: "En attente",
  RESOLU: "Résolu",
  FERME: "Fermé",
};

/** Ouvert ou en attente = à traiter (ambre), en cours = bleu, résolu = vert, fermé = gris. */
export const TICKET_STATUS_TONES: Record<TicketStatus, StatusTone> = {
  OUVERT: "warning",
  EN_COURS: "info",
  EN_ATTENTE: "warning",
  RESOLU: "success",
  FERME: "neutral",
};

export const TICKET_PRIORITY_LABELS: Record<TicketPriority, string> = {
  BASSE: "Basse",
  NORMALE: "Normale",
  HAUTE: "Haute",
  URGENTE: "Urgente",
};

export const TICKET_PRIORITY_TONES: Record<TicketPriority, StatusTone> = {
  BASSE: "neutral",
  NORMALE: "neutral",
  HAUTE: "warning",
  URGENTE: "danger",
};
