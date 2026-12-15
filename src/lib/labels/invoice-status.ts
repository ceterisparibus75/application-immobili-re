import type { InvoiceStatus } from "@/generated/prisma/client";

/**
 * Libellés et variantes de badge des statuts de facture — source unique pour la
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

export type InvoiceStatusVariant = "default" | "success" | "warning" | "destructive" | "secondary" | "outline";

export const INVOICE_STATUS_VARIANTS: Record<InvoiceStatus, InvoiceStatusVariant> = {
  BROUILLON: "outline",
  VALIDEE: "secondary",
  ENVOYEE: "default",
  EN_ATTENTE: "default",
  PAYE: "success",
  PARTIELLEMENT_PAYE: "warning",
  EN_RETARD: "destructive",
  RELANCEE: "destructive",
  LITIGIEUX: "destructive",
  IRRECOUVRABLE: "secondary",
  ANNULEE: "outline",
};
