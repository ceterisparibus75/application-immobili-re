import type { SupplierInvoiceStatus, SupplierPaymentStatus } from "@/generated/prisma/client";
import type { StatusTone } from "./status-tone";

/** Libellés et tons des factures fournisseurs — source unique (liste, fiche, filtres). */
export const SUPPLIER_INVOICE_STATUS_LABELS: Record<SupplierInvoiceStatus, string> = {
  PENDING_REVIEW: "À valider",
  VALIDATED: "Validée",
  REJECTED: "Rejetée",
  PAID: "Payée",
  ARCHIVED: "Archivée",
};

export const SUPPLIER_INVOICE_STATUS_TONES: Record<SupplierInvoiceStatus, StatusTone> = {
  PENDING_REVIEW: "warning",
  VALIDATED: "success",
  REJECTED: "danger",
  PAID: "success",
  ARCHIVED: "neutral",
};

/** Ordre des options du filtre de statut. */
export const SUPPLIER_INVOICE_STATUS_OPTIONS = (Object.keys(SUPPLIER_INVOICE_STATUS_LABELS) as SupplierInvoiceStatus[]).map(
  (value) => ({ value, label: SUPPLIER_INVOICE_STATUS_LABELS[value] }),
);

/** Statut du paiement d'une facture fournisseur (virement SEPA / Qonto). */
export const SUPPLIER_PAYMENT_STATUS_LABELS: Record<SupplierPaymentStatus, string> = {
  PENDING: "À exécuter",
  SUBMITTED: "Soumis",
  CONFIRMED: "Confirmé",
  FAILED: "Échec",
  CANCELLED: "Annulé",
};

export const SUPPLIER_PAYMENT_STATUS_TONES: Record<SupplierPaymentStatus, StatusTone> = {
  PENDING: "warning",
  SUBMITTED: "info",
  CONFIRMED: "success",
  FAILED: "danger",
  CANCELLED: "neutral",
};
