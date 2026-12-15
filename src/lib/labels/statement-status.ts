import type { StatementStatus } from "@/generated/prisma/client";
import type { StatusTone } from "./status-tone";

/**
 * Libellés et tons des statuts de relevé de gestion — source unique pour la liste des
 * relevés et leur fiche.
 */
export const STATEMENT_STATUS_LABELS: Record<StatementStatus, string> = {
  BROUILLON: "Brouillon",
  VALIDE: "Validé",
  PAYE: "Payé",
  PARTIELLEMENT_PAYE: "Partiellement payé",
  REGULARISE: "Régularisé",
  VERIFIE: "Vérifié",
  CONFORME: "Conforme",
  LITIGE: "Litige",
};

export const STATEMENT_STATUS_TONES: Record<StatementStatus, StatusTone> = {
  BROUILLON: "neutral",
  VALIDE: "info",
  PAYE: "success",
  PARTIELLEMENT_PAYE: "warning",
  REGULARISE: "success",
  VERIFIE: "info",
  CONFORME: "success",
  LITIGE: "danger",
};
