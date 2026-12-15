import type { InvoiceStatus } from "@/generated/prisma/client";
import type { StatusTone } from "./status-tone";

/**
 * Libellés et tons (couleur sémantique) des statuts de facture — source unique pour la
 * liste des factures et la fiche facture (un seul libellé « Partiellement payée »).
 */
export const INVOICE_STATUS_LABELS: Record<InvoiceStatus, string> = {
  BROUILLON: "Brouillon",
  VALIDEE: "Validée",
  ENVOYEE: "Envoyée",
  EN_ATTENTE: "En attente",
  PAYE: "Payée",
  PARTIELLEMENT_PAYE: "Partiellement payée",
  EN_RETARD: "En retard",
  RELANCEE: "Relancée",
  LITIGIEUX: "Litigieux",
  IRRECOUVRABLE: "Irrécouvrable",
  ANNULEE: "Annulée",
};

export const INVOICE_STATUS_TONES: Record<InvoiceStatus, StatusTone> = {
  BROUILLON: "neutral",
  VALIDEE: "info",
  ENVOYEE: "info",
  EN_ATTENTE: "info",
  PAYE: "success",
  PARTIELLEMENT_PAYE: "warning",
  EN_RETARD: "danger",
  RELANCEE: "danger",
  LITIGIEUX: "danger",
  IRRECOUVRABLE: "neutral",
  ANNULEE: "neutral",
};

/** Variante de `Badge` = ton du statut (alias conservé pour les appels existants). */
export type InvoiceStatusVariant = StatusTone;
export const INVOICE_STATUS_VARIANTS: Record<InvoiceStatus, InvoiceStatusVariant> = INVOICE_STATUS_TONES;
