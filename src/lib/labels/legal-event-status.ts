import type { LegalEventStatus } from "@/generated/prisma/client";
import type { StatusTone } from "./status-tone";

/** Libellés et tons des événements juridiques d'un bail (historique de la fiche bail). */
export const LEGAL_EVENT_STATUS_LABELS: Record<LegalEventStatus, string> = {
  OUVERT: "Ouvert",
  EN_COURS: "En cours",
  RESOLU: "Résolu",
  CLASSE: "Classé",
};

export const LEGAL_EVENT_STATUS_TONES: Record<LegalEventStatus, StatusTone> = {
  OUVERT: "warning",
  EN_COURS: "info",
  RESOLU: "success",
  CLASSE: "neutral",
};
