import { invoiceOutstanding, type OutstandingCreditNote } from "@/lib/invoice-outstanding";
import { UNPAID_INVOICE_STATUSES } from "@/lib/invoice-unpaid";
import { REVENUE_INVOICE_TYPES } from "@/lib/invoice-revenue-scope";

/** Types de revenus : règle unique du périmètre revenu (src/lib/invoice-revenue-scope.ts). */
export const REPORT_REVENUE_INVOICE_TYPES = REVENUE_INVOICE_TYPES;

export const REPORT_ACTIVE_INVOICE_STATUSES = [
  "VALIDEE",
  "ENVOYEE",
  "EN_ATTENTE",
  "EN_RETARD",
  "PARTIELLEMENT_PAYE",
  "RELANCEE",
  "LITIGIEUX",
  "PAYE",
] as const;

/** Statuts d'une facture non soldée : règle unique `UNPAID_INVOICE_STATUSES` (src/lib/invoice-unpaid.ts). */
export const REPORT_OUTSTANDING_INVOICE_STATUSES = UNPAID_INVOICE_STATUSES;

export type ReportInvoiceWithPayments = {
  totalTTC: number;
  isThirdPartyManaged?: boolean | null;
  expectedNetAmount?: number | null;
  payments?: Array<{ amount: number | null; paidAt?: Date | string | null }> | null;
  /** Avoirs rattachés : déduits du reste dû quand ils sont chargés (règle unique). */
  creditNotes?: OutstandingCreditNote[] | null;
};

export function roundCurrency(amount: number): number {
  return Math.round(amount * 100) / 100;
}

export function getPaidAmount(invoice: ReportInvoiceWithPayments): number {
  return roundCurrency(
    (invoice.payments ?? []).reduce((sum, payment) => sum + (payment.amount ?? 0), 0)
  );
}

export function getPaidAmountInPeriod(invoice: ReportInvoiceWithPayments, from: Date, to: Date): number {
  return roundCurrency(
    (invoice.payments ?? []).reduce((sum, payment) => {
      if (!payment.paidAt) return sum;
      const paidAt = new Date(payment.paidAt);
      if (paidAt < from || paidAt > to) return sum;
      return sum + (payment.amount ?? 0);
    }, 0)
  );
}

/** Reste dû : délègue à la règle unique `invoiceOutstanding` (paiements, net de gestion de tiers, avoirs). */
export function getOutstandingAmount(invoice: ReportInvoiceWithPayments): number {
  return invoiceOutstanding(invoice);
}
