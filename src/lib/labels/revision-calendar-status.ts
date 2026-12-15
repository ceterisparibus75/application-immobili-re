import type { StatusTone } from "./status-tone";

/** Statut d'une échéance du calendrier des révisions de loyer (calculé, non stocké). */
export type CalendarEventStatus = "PENDING" | "INDEX_KNOWN" | "INDEX_EXPECTED" | "NO_CHANGE" | "BLOCKED";

/** Libellés et tons du calendrier des révisions — source unique (réexportée par `indexation-labels.ts`). */
export const CALENDAR_STATUS_LABELS: Record<CalendarEventStatus, string> = {
  PENDING: "En attente de validation",
  INDEX_KNOWN: "Indice connu",
  INDEX_EXPECTED: "Indice attendu",
  NO_CHANGE: "Aucune variation",
  BLOCKED: "Bloquée",
};

export const CALENDAR_STATUS_TONES: Record<CalendarEventStatus, StatusTone> = {
  PENDING: "warning",
  INDEX_KNOWN: "info",
  INDEX_EXPECTED: "neutral",
  NO_CHANGE: "neutral",
  BLOCKED: "danger",
};
