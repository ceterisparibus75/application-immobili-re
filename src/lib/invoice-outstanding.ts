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
 * - Jamais négatif : un surplus (trop-perçu, avoir supérieur au reste dû) est un
 *   crédit du locataire, suivi ailleurs (solde du compte locataire).
 */

export type OutstandingCreditNote = {
  totalTTC: number;
  status?: string | null;
  invoiceType?: string | null;
};

export type OutstandingInvoice = {
  totalTTC: number;
  isThirdPartyManaged?: boolean | null;
  expectedNetAmount?: number | null;
  payments?: Array<{ amount: number | null }> | null;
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

function round2(amount: number): number {
  return Math.round(amount * 100) / 100;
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

/** Somme des paiements imputés (arrondie au centime). */
export function invoicePaidAmount(invoice: Pick<OutstandingInvoice, "payments">): number {
  return round2((invoice.payments ?? []).reduce((sum, p) => sum + (p.amount ?? 0), 0));
}

/** Crédit apporté par les avoirs émis rattachés (valeur positive, arrondie au centime). */
export function invoiceCreditedAmount(invoice: Pick<OutstandingInvoice, "creditNotes">): number {
  return round2(
    (invoice.creditNotes ?? []).reduce((sum, cn) => {
      if (cn.invoiceType != null && cn.invoiceType !== "AVOIR") return sum;
      if (cn.status != null && (CREDIT_NOTE_NOT_EMITTED_STATUSES as readonly string[]).includes(cn.status)) return sum;
      return cn.totalTTC < 0 ? sum - cn.totalTTC : sum;
    }, 0),
  );
}

export function invoiceOutstanding(invoice: OutstandingInvoice, options: { basis?: OutstandingBasis } = {}): number {
  const target = invoiceExpectedAmount(invoice, options.basis);
  const remaining = round2(target - invoicePaidAmount(invoice) - invoiceCreditedAmount(invoice));
  return Math.max(0, remaining);
}
