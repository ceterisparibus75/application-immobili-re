import type { RentValuationStatus, ValuationStatus } from "@/generated/prisma/client";
import type { StatusTone } from "./status-tone";

/**
 * Libellés et tons des statuts d'évaluation — avis de valeur d'un immeuble
 * (`ValuationStatus` : liste et fiche de l'avis) et évaluations de loyer d'un bail
 * (`RentValuationStatus`, mêmes valeurs).
 */
export const VALUATION_STATUS_LABELS: Record<ValuationStatus & RentValuationStatus, string> = {
  DRAFT: "Brouillon",
  IN_PROGRESS: "En cours",
  COMPLETED: "Terminée",
  ARCHIVED: "Archivée",
};

export const VALUATION_STATUS_TONES: Record<ValuationStatus & RentValuationStatus, StatusTone> = {
  DRAFT: "neutral",
  IN_PROGRESS: "info",
  COMPLETED: "success",
  ARCHIVED: "neutral",
};
