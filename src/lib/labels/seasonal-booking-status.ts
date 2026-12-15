import type { SeasonalBookingStatus } from "@/generated/prisma/client";
import type { StatusTone } from "./status-tone";

/**
 * Libellés et tons des réservations saisonnières — source unique.
 * « Check-in / Check-out / No-show » remplacés le 15/12/2026 (texte visible en français).
 */
export const SEASONAL_BOOKING_STATUS_LABELS: Record<SeasonalBookingStatus, string> = {
  PENDING: "En attente",
  CONFIRMED: "Confirmée",
  CHECKED_IN: "Séjour en cours",
  CHECKED_OUT: "Séjour terminé",
  CANCELLED: "Annulée",
  NO_SHOW: "Non présenté",
};

export const SEASONAL_BOOKING_STATUS_TONES: Record<SeasonalBookingStatus, StatusTone> = {
  PENDING: "warning",
  CONFIRMED: "success",
  CHECKED_IN: "info",
  CHECKED_OUT: "neutral",
  CANCELLED: "neutral",
  NO_SHOW: "danger",
};
