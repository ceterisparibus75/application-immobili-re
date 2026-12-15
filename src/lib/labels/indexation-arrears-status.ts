import type { ArrearsPeriodStatus } from "@/lib/indexation-arrears";
import type { StatusTone } from "./status-tone";

/**
 * Libellés et tons des périodes de la carte « Rappels d'indexation non facturés » de la
 * fiche bail (`lease-indexation-arrears-card.tsx`) : écart et statut de chaque facture.
 */
export const ARREARS_PERIOD_STATUS_LABELS: Record<ArrearsPeriodStatus, string> = {
  OK: "Conforme",
  UNDER_BILLED: "Sous-facturé",
  OVER_BILLED: "Sur-facturé",
  EXCLUDED: "Hors indexation",
  UNKNOWN: "Non calculable",
};

export const ARREARS_PERIOD_STATUS_TONES: Record<ArrearsPeriodStatus, StatusTone> = {
  OK: "success",
  UNDER_BILLED: "warning",
  OVER_BILLED: "danger",
  EXCLUDED: "neutral",
  UNKNOWN: "neutral",
};
