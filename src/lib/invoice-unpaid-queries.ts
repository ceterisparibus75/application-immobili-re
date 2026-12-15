import { prisma } from "@/lib/prisma";
import {
  INVOICE_REMAINING_DUE_SELECT,
  invoiceRemainingDue,
  UNPAID_EPSILON,
  unpaidInvoiceWhere,
  type UnpaidWhereOptions,
} from "@/lib/invoice-unpaid";

/**
 * Nombre de factures impayées selon la règle unique (src/lib/invoice-unpaid.ts) :
 * candidates filtrées en base (types, statuts, échéance), puis reste dû
 * (paiements + avoirs émis) vérifié sur les lignes chargées. Un simple `count`
 * compterait à tort une facture déjà couverte par un avoir non lettré.
 */
export async function countUnpaidInvoices(options: UnpaidWhereOptions): Promise<number> {
  const rows = await prisma.invoice.findMany({
    where: unpaidInvoiceWhere(options),
    select: { ...INVOICE_REMAINING_DUE_SELECT, invoiceType: true, status: true },
  });
  return rows.filter((row) => invoiceRemainingDue(row) > UNPAID_EPSILON).length;
}
