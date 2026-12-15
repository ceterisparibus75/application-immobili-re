import type { Prisma } from "@/generated/prisma/client";
import {
  INVOICE_REMAINING_DUE_SELECT,
  invoiceRemainingDue,
  UNPAID_EPSILON,
  unpaidInvoiceWhere,
  type UnpaidCandidate,
} from "@/lib/invoice-unpaid";

/**
 * Montant dû affiché au locataire sur son portail (audit du 17/12/2026, A99) :
 * règle unique des impayés (`src/lib/invoice-unpaid.ts`), base « locataire » (TTC,
 * jamais le net du mandataire), paiements ET avoirs émis déduits.
 * Choix d'écran conservés : les dépôts de garantie à verser restent dus par le
 * locataire (inclus) ; une facture en litige (LITIGIEUX) n'est pas réclamée ici.
 */
export function portalUnpaidInvoiceWhere(societyId: string, tenantIds: readonly string[]): Prisma.InvoiceWhereInput {
  return {
    ...unpaidInvoiceWhere({ societyId, deposits: "include", excludeStatuses: ["LITIGIEUX"] }),
    tenantId: { in: [...tenantIds] },
  };
}

export const PORTAL_UNPAID_INVOICE_SELECT = {
  ...INVOICE_REMAINING_DUE_SELECT,
  id: true,
  invoiceType: true,
  status: true,
  dueDate: true,
} satisfies Prisma.InvoiceSelect;

type PortalUnpaidRow = UnpaidCandidate & { dueDate: Date };

/** Factures réellement dues (reste dû > 0,01 €), montant total et prochaine échéance. */
export function portalAmountDue<T extends PortalUnpaidRow>(invoices: readonly T[]) {
  const due = invoices
    .map((invoice) => ({ invoice, remaining: invoiceRemainingDue(invoice, { basis: "locataire" }) }))
    .filter((row) => row.remaining > UNPAID_EPSILON)
    .sort((a, b) => new Date(a.invoice.dueDate).getTime() - new Date(b.invoice.dueDate).getTime());
  const amountDue = Math.round(due.reduce((sum, row) => sum + row.remaining, 0) * 100) / 100;
  return {
    amountDue,
    invoiceCount: due.length,
    nextDueDate: due[0]?.invoice.dueDate ?? null,
  };
}
