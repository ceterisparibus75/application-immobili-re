import type { Prisma } from "@/generated/prisma/client";
import {
  INVOICE_REMAINING_DUE_SELECT,
  invoiceRemainingDue,
  UNPAID_EPSILON,
  unpaidInvoiceWhere,
  type UnpaidCandidate,
} from "@/lib/invoice-unpaid";
import { signedBalance } from "@/lib/money-cents";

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

/**
 * Reste dû d'un document compté dans le montant dû du portail (A219) : règle unique
 * (`invoiceRemainingDue`, base « locataire »), facture en litige écartée comme dans
 * `portalUnpaidInvoiceWhere`, 0 sous le centime. Seule source du reste dû affiché au
 * locataire : carte « Montant dû » ET liste « Factures et avoirs ».
 */
export function portalInvoiceRemainingDue(invoice: UnpaidCandidate): number {
  if (invoice.status === "LITIGIEUX") return 0;
  const remaining = invoiceRemainingDue(invoice, { basis: "locataire" });
  return remaining > UNPAID_EPSILON ? remaining : 0;
}

/** Factures réellement dues (reste dû > 0,01 €), montant total et prochaine échéance. */
export function portalAmountDue<T extends PortalUnpaidRow>(invoices: readonly T[]) {
  const due = invoices
    .map((invoice) => ({ invoice, remaining: portalInvoiceRemainingDue(invoice) }))
    .filter((row) => row.remaining > 0)
    .sort((a, b) => new Date(a.invoice.dueDate).getTime() - new Date(b.invoice.dueDate).getTime());
  const amountDue = signedBalance(due.map((row) => row.remaining));
  return {
    amountDue,
    invoiceCount: due.length,
    nextDueDate: due[0]?.invoice.dueDate ?? null,
  };
}

/**
 * Facture échue pour le locataire (18/12/2026) : reste dû (règle du montant dû,
 * `portalInvoiceRemainingDue`) ET échéance strictement dépassée — même critère que
 * `isInvoiceOverdue` côté gestion. Le statut EN_RETARD n'est qu'une étiquette posée
 * par la tâche du lundi : il ne décide jamais du retard.
 */
export function isPortalInvoiceOverdue(
  invoice: { dueDate: Date | string | null | undefined; remainingDue: number },
  now: Date = new Date(),
): boolean {
  if (!invoice.dueDate || !(invoice.remainingDue > 0)) return false;
  return new Date(invoice.dueDate).getTime() < now.getTime();
}

/**
 * Statut affiché au locataire (badge « Factures et avoirs », historique des
 * paiements) : « En retard » (`EN_RETARD`) dès l'échéance passée s'il reste dû,
 * quel que soit le statut enregistré (ENVOYEE, VALIDEE… affichaient « En attente ») ;
 * sinon le statut enregistré.
 */
export function portalDisplayedInvoiceStatus<S extends string>(
  invoice: { status: S; dueDate: Date | string | null | undefined; remainingDue: number },
  now: Date = new Date(),
): S | "EN_RETARD" {
  return isPortalInvoiceOverdue(invoice, now) ? "EN_RETARD" : invoice.status;
}
