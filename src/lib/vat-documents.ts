/**
 * Documents clients qui portent de la TVA (15/12/2026, audit A40).
 *
 * Une quittance (type `QUITTANCE`, série `QIT`) est un reçu : elle reprend la TVA
 * de l'appel de loyer qu'elle constate, mais ne crée ni TVA ni écriture
 * (`createCustomerInvoiceJournalEntry` la refuse). La compter dans le contrôle de
 * TVA doublait la TVA collectée (200 € d'appel + 200 € de quittance = 400 €).
 *
 * Un avoir (`AVOIR`, ou montant TTC négatif) diminue la TVA collectée : il est
 * enregistré en montants positifs, comme dans `createCustomerInvoiceJournalEntry`
 * qui le passe au débit du compte 4457.
 *
 * Module pur (import de type uniquement).
 */

import type { InvoiceType } from "@/generated/prisma/client";

/** Types de documents clients qui ne portent jamais de TVA propre. */
export const NON_VAT_DOCUMENT_INVOICE_TYPES = ["QUITTANCE"] as const satisfies readonly InvoiceType[];

export function isVatDocumentInvoice(invoiceType: string | null | undefined): boolean {
  return !NON_VAT_DOCUMENT_INVOICE_TYPES.includes(invoiceType as (typeof NON_VAT_DOCUMENT_INVOICE_TYPES)[number]);
}

/** Filtre Prisma à fusionner dans un `where` sur Invoice. */
export const VAT_DOCUMENT_INVOICE_WHERE = {
  invoiceType: { notIn: [...NON_VAT_DOCUMENT_INVOICE_TYPES] },
};

/**
 * TVA collectée signée d'un document client : positive pour une facture,
 * négative pour un avoir, nulle pour une quittance.
 */
export function signedCustomerInvoiceVat(invoice: {
  invoiceType?: string | null;
  totalVAT: number;
  totalTTC?: number | null;
}): number {
  if (!isVatDocumentInvoice(invoice.invoiceType)) return 0;
  const isCreditNote = invoice.invoiceType === "AVOIR" || (invoice.totalTTC ?? 0) < 0;
  const amount = Math.abs(invoice.totalVAT);
  return isCreditNote ? -amount : amount;
}
