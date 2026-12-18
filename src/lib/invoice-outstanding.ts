/**
 * Reste dû d'une facture — calcul unique (règle du 15/12/2026, voir
 * `src/lib/invoice-unpaid.ts` pour la définition complète d'une facture impayée).
 *
 * reste dû = montant attendu − paiements imputés − avoirs émis rattachés
 *
 * - Montant attendu : `totalTTC`, ou, pour une facture sous gestion de tiers
 *   (`basis: "bailleur"`, par défaut), le net reversé par le mandataire
 *   (`expectedNetAmount`) quand il est renseigné. `basis: "locataire"` garde le
 *   TTC : c'est ce que le locataire doit (montant d'une relance).
 * - Avoirs : seuls les avoirs émis (ni brouillon ni annulé) et de montant
 *   négatif réduisent le reste dû, qu'ils aient été lettrés ou non — le lettrage
 *   (`lettrerAvoirSurOrigine`) ne crée pas de paiement, il ne fait que changer les
 *   statuts : l'avoir doit donc toujours être déduit ici. Un avoir de montant
 *   positif est une anomalie (diagnostic de cohérence) et n'est jamais compté.
 *   Les avoirs ne sont pris en compte que si l'appelant les a chargés
 *   (`creditNotes`) : sans eux, le calcul reste celui des seuls paiements.
 * - Date d'arrêté (`asOf`, audit Codex A178 du 16/12/2026) : le reste dû à une
 *   date ne compte que les paiements (`paidAt`) et les avoirs (`issueDate`) datés
 *   jusqu'à ce jour civil de Paris inclus (`startOfNextAccountingDay`, borne
 *   exclusive). Une facture de 2026 réglée en 2027 reste due au 31/12/2026.
 *   Les dates doivent avoir été chargées : sinon le calcul refuse (erreur).
 * - Jamais négatif : un surplus (trop-perçu, avoir supérieur au reste dû) est un
 *   crédit du locataire, suivi ailleurs (solde du compte locataire).
 */

import { startOfNextAccountingDay } from "@/lib/accounting-dates";
import { signedBalance } from "@/lib/money-cents";

export type OutstandingCreditNote = {
  totalTTC: number;
  status?: string | null;
  invoiceType?: string | null;
  /** Date d'émission de l'avoir : requise pour un reste dû à une date (`asOf`). */
  issueDate?: Date | string | null;
};

export type OutstandingInvoice = {
  totalTTC: number;
  isThirdPartyManaged?: boolean | null;
  expectedNetAmount?: number | null;
  /** `paidAt` requis pour un reste dû à une date (`asOf`). */
  payments?: Array<{ amount: number | null; paidAt?: Date | string | null }> | null;
  creditNotes?: OutstandingCreditNote[] | null;
};

export type OutstandingBasis = "bailleur" | "locataire";

/** Statuts d'un document (facture ou avoir) non émis : brouillon ou annulé. */
export const INVOICE_NOT_EMITTED_STATUSES = ["BROUILLON", "ANNULEE"] as const;

/** Statuts d'avoir qui ne réduisent jamais le reste dû de la facture d'origine. */
export const CREDIT_NOTE_NOT_EMITTED_STATUSES = INVOICE_NOT_EMITTED_STATUSES;

/**
 * Document émis (ni brouillon ni annulé) : seul un document émis compte comme
 * facturé ou crédité (reste dû, rappels d'indexation). Un statut absent est
 * réputé émis (données partielles des appelants historiques).
 */
export function isInvoiceEmitted(status: string | null | undefined): boolean {
  return status == null || !(INVOICE_NOT_EMITTED_STATUSES as readonly string[]).includes(status);
}

/** Montant attendu : TTC, ou net du mandataire en gestion de tiers (base bailleur). */
export function invoiceExpectedAmount(
  invoice: Pick<OutstandingInvoice, "totalTTC" | "isThirdPartyManaged" | "expectedNetAmount">,
  basis: OutstandingBasis = "bailleur",
): number {
  if (basis === "bailleur" && invoice.isThirdPartyManaged && typeof invoice.expectedNetAmount === "number") {
    return invoice.expectedNetAmount;
  }
  return invoice.totalTTC;
}

/** Somme des paiements imputés (chaque paiement arrondi au centime avant l'addition, `signedBalance`). */
export function invoicePaidAmount(invoice: Pick<OutstandingInvoice, "payments">): number {
  return signedBalance((invoice.payments ?? []).map((p) => p.amount ?? 0));
}

/** Crédit apporté par les avoirs émis rattachés (valeur positive, chaque avoir arrondi au centime avant l'addition). */
export function invoiceCreditedAmount(invoice: Pick<OutstandingInvoice, "creditNotes">): number {
  return signedBalance(
    (invoice.creditNotes ?? [])
      .filter((cn) => cn.invoiceType == null || cn.invoiceType === "AVOIR")
      .filter((cn) => cn.status == null || !(CREDIT_NOTE_NOT_EMITTED_STATUSES as readonly string[]).includes(cn.status))
      .map((cn) => (cn.totalTTC < 0 ? -cn.totalTTC : 0)),
  );
}

export type OutstandingOptions = {
  basis?: OutstandingBasis;
  /** Date d'arrêté : seuls les paiements et avoirs datés jusqu'à ce jour (Paris) comptent. */
  asOf?: Date;
};

function datedUpTo(value: Date | string | null | undefined, cutoff: Date, what: string): boolean {
  if (value === undefined) {
    throw new Error(`Reste dû à une date : la date ${what} doit être chargée.`);
  }
  if (value === null) return false;
  return new Date(value).getTime() < cutoff.getTime();
}

/**
 * Paiements et avoirs retenus à la date d'arrêté (tous sans `asOf`).
 * Exporté pour les appelants qui affichent le détail à une date.
 */
export function invoiceAsOf<T extends OutstandingInvoice>(invoice: T, asOf: Date | undefined): T {
  if (!asOf) return invoice;
  const cutoff = startOfNextAccountingDay(asOf);
  return {
    ...invoice,
    payments: (invoice.payments ?? []).filter((p) => datedUpTo(p.paidAt, cutoff, "de paiement (paidAt)")),
    creditNotes: invoice.creditNotes
      ? invoice.creditNotes.filter((cn) => datedUpTo(cn.issueDate, cutoff, "d'émission de l'avoir (issueDate)"))
      : invoice.creditNotes,
  };
}

export function invoiceOutstanding(invoice: OutstandingInvoice, options: OutstandingOptions = {}): number {
  const scoped = invoiceAsOf(invoice, options.asOf);
  const target = invoiceExpectedAmount(scoped, options.basis);
  // Règle unique des soldes (`signedBalance`) : montants arrondis au centime avant l'addition.
  const remaining = signedBalance([target, -invoicePaidAmount(scoped), -invoiceCreditedAmount(scoped)]);
  return Math.max(0, remaining);
}

/**
 * Montant exigible net d'une facture (audit A280 du 16/12/2026) : montant attendu
 * (TTC, ou net du mandataire en gestion de tiers) moins les avoirs émis rattachés,
 * à la date d'arrêté si elle est donnée. Dénominateur unique du taux de
 * recouvrement : une facture de 1 000 € créditée de 200 € et réglée de 800 € est
 * recouvrée à 100 %. Jamais négatif.
 */
export function invoiceNetDue(invoice: OutstandingInvoice, options: OutstandingOptions = {}): number {
  const scoped = invoiceAsOf(invoice, options.asOf);
  return Math.max(0, signedBalance([invoiceExpectedAmount(scoped, options.basis), -invoiceCreditedAmount(scoped)]));
}

/**
 * Recouvrement d'un ensemble de factures à une date (A280) : exigible net
 * (`invoiceNetDue`), reste dû (`invoiceOutstanding`) et recouvré = exigible − reste
 * dû (un trop-perçu n'augmente pas le taux). Taux `null` si rien n'est exigible.
 */
export function invoiceRecovery(
  invoices: readonly OutstandingInvoice[],
  options: OutstandingOptions = {},
): { netDue: number; outstanding: number; recovered: number; rate: number | null } {
  let netDueCents = 0;
  let outstandingCents = 0;
  for (const invoice of invoices) {
    const due = Math.round(invoiceNetDue(invoice, options) * 100);
    const open = Math.min(due, Math.round(invoiceOutstanding(invoice, options) * 100));
    netDueCents += due;
    outstandingCents += open;
  }
  const recoveredCents = netDueCents - outstandingCents;
  return {
    netDue: netDueCents / 100,
    outstanding: outstandingCents / 100,
    recovered: recoveredCents / 100,
    rate: netDueCents > 0 ? recoveredCents / netDueCents : null,
  };
}
