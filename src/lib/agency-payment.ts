/**
 * Règlement « encaissé par l'agence » et règlements d'un même compte rendu de
 * gestion (gestion déléguée à une agence).
 *
 * Quand une agence encaisse le loyer, retient ses honoraires et vire le net au
 * propriétaire, le locataire a tout payé. La confirmation du compte rendu crée
 * donc, sur chaque facture :
 *   - le règlement du virement net (« Virement agence », rapprochable) ;
 *   - un règlement technique « Encaissé par l'agence » (`collectedByAgency`)
 *     pour la part retenue par l'agence : TTC − net, ou tout le TTC si le net
 *     est nul ou négatif.
 * Le compte du locataire, le solde de tout compte, le relevé et le « solde
 * précédent » des PDF additionnent les règlements sans règle spéciale. Le
 * règlement agence n'est jamais rapproché d'une ligne de banque (aucune somme
 * n'est arrivée sur le compte) et n'a pas d'écriture de banque : l'écriture du
 * virement de l'agence (512 net, 622 honoraires, 411 brut) solde déjà le 411.
 */

export const AGENCY_PAYMENT_METHOD = "Encaissé par l'agence";

/** Filtre Prisma : règlements qui correspondent à un mouvement de banque possible. */
export const BANK_PAYMENT_WHERE = { collectedByAgency: false } as const;

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Part retenue par l'agence sur une facture de compte rendu : TTC − net, ou
 * tout le TTC si le net est nul ou négatif. 0 si rien n'est retenu (net ≥ TTC).
 */
export function agencyRetainedAmount(totalTTC: number, netTransfer: number): number {
  const retained = netTransfer > 0 ? round2(totalTTC - netTransfer) : round2(totalTTC);
  return retained > 0 ? retained : 0;
}

/** Préfixe de référence des règlements créés par un compte rendu confirmé. */
export const REPORT_PAYMENT_REFERENCE_PREFIX = "CRG ";

export type GroupablePayment = {
  id: string;
  amount: number;
  reference: string | null;
  collectedByAgency?: boolean | null;
  invoice: { leaseId?: string | null; isThirdPartyManaged?: boolean | null } | null;
};

/**
 * Clé des règlements d'un même compte rendu : même bail, même référence
 * « CRG <période> », facture en gestion de tiers. Jamais un règlement agence.
 */
export function reportPaymentGroupKey(payment: GroupablePayment): string | null {
  if (payment.collectedByAgency) return null;
  if (!payment.invoice?.isThirdPartyManaged || !payment.invoice.leaseId) return null;
  const reference = payment.reference?.trim();
  if (!reference || !reference.startsWith(REPORT_PAYMENT_REFERENCE_PREFIX)) return null;
  return `${payment.invoice.leaseId}|${reference}`;
}

/**
 * Groupe unique de règlements d'un même compte rendu (au moins deux) dont la
 * somme égale le virement de l'agence, au centime près. Plusieurs groupes
 * possibles : aucun (choix laissé à l'utilisateur).
 */
export function findReportPaymentGroup<T extends GroupablePayment>(payments: T[], amount: number): T[] | null {
  const groups = new Map<string, T[]>();
  for (const payment of payments) {
    const key = reportPaymentGroupKey(payment);
    if (!key) continue;
    const list = groups.get(key) ?? [];
    list.push(payment);
    groups.set(key, list);
  }
  const matching = [...groups.values()].filter(
    (group) => group.length >= 2 && Math.abs(round2(group.reduce((s, p) => s + p.amount, 0)) - amount) <= 0.01,
  );
  return matching.length === 1 ? matching[0]! : null;
}
