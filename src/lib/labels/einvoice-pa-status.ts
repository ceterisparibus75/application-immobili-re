import type { FlowStatus } from "@/lib/pa-client";
import type { StatusTone } from "./status-tone";

/**
 * Libellés et tons du cycle de vie d'une facture électronique sur la Plateforme Agréée
 * (statut PA, `ppfStatus`) — source unique.
 */
export const EINVOICE_PA_STATUS_LABELS: Record<FlowStatus, string> = {
  DEPOSEE: "Déposée",
  EN_COURS_TRAITEMENT: "En cours de traitement",
  VALIDEE: "Validée",
  REJETEE: "Rejetée",
  TRANSMISE: "Transmise",
  MISE_A_DISPOSITION: "Mise à disposition",
  RECUE: "Reçue",
  REFUSEE: "Refusée",
  EN_COURS_DE_PAIEMENT: "En cours de paiement",
  PAYEE: "Payée",
  ABANDONNER: "Abandonnée",
};

export const EINVOICE_PA_STATUS_TONES: Record<FlowStatus, StatusTone> = {
  DEPOSEE: "info",
  EN_COURS_TRAITEMENT: "info",
  VALIDEE: "success",
  REJETEE: "danger",
  TRANSMISE: "info",
  MISE_A_DISPOSITION: "info",
  RECUE: "success",
  REFUSEE: "danger",
  EN_COURS_DE_PAIEMENT: "info",
  PAYEE: "success",
  ABANDONNER: "neutral",
};
