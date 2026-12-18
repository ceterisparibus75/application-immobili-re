/**
 * Règlement « encaissé par l'agence » et règlements d'un même compte rendu de
 * gestion (gestion déléguée à une agence). Fonctions pures, sans base.
 *
 * Quand une agence encaisse le loyer, garde sa part et vire le net au
 * propriétaire, le locataire a tout payé. Chaque facture en gestion de tiers
 * soldée par le net reçoit donc deux règlements :
 *   - le règlement du virement net (rapprochable avec le relevé bancaire) ;
 *   - un règlement technique « Encaissé par l'agence » (`collectedByAgency`)
 *     pour la part gardée par l'agence : TTC − net, ou tout le TTC si le net
 *     est nul ou négatif.
 * Le compte du locataire, le solde de tout compte, le relevé et le « solde
 * précédent » des PDF additionnent les règlements sans règle spéciale. Le
 * règlement agence n'est jamais rapproché d'une ligne de banque (aucune somme
 * n'est arrivée sur le compte), n'a pas d'écriture d'encaissement de banque et
 * ne donne lieu à aucune quittance (l'agence, mandataire du bailleur, la
 * délivre). Création en base : `src/lib/agency-settlement.ts` ; écritures des
 * comptes rendus : `createAgencyCollectionJournalEntry`
 * (`src/lib/accounting-automation.ts`).
 */

export const AGENCY_PAYMENT_METHOD = "Encaissé par l'agence";

/** Filtre Prisma : règlements qui correspondent à un mouvement de banque possible. */
export const BANK_PAYMENT_WHERE = { collectedByAgency: false } as const;

/** Refus d'émettre une quittance pour un loyer encaissé par l'agence (message affiché). */
export const AGENCY_QUITTANCE_REFUSAL =
  "Loyer encaissé par l'agence de gestion : c'est l'agence, mandataire du bailleur, qui délivre la quittance. L'application n'en émet pas pour ce loyer.";

/** Montant en centimes entiers (comparaisons exactes, sans erreur de flottant). */
export function toCents(amount: number): number {
  return Math.round(amount * 100);
}

function round2(value: number): number {
  return toCents(value) / 100;
}

/**
 * Part gardée par l'agence sur une facture soldée par le net : TTC − net, ou
 * tout le TTC si le net est nul ou négatif. 0 si rien n'est gardé (net ≥ TTC).
 */
export function agencyRetainedAmount(totalTTC: number, netTransfer: number): number {
  const retained = netTransfer > 0 ? round2(totalTTC - netTransfer) : round2(totalTTC);
  return retained > 0 ? retained : 0;
}

/**
 * Écart anormal entre la part gardée par l'agence et ses honoraires TTC :
 * |TTC − net − honoraires TTC| au-delà d'un centime par facture (arrondis de
 * la répartition). Renvoie l'écart en euros, ou null s'il est normal.
 */
export function agencyFeeGap(
  parts: Array<{ totalTTC: number; netTransfer: number; feeAmountTTC: number }>,
): number | null {
  const gapCents = parts.reduce(
    (sum, p) => sum + toCents(p.totalTTC) - toCents(p.netTransfer) - toCents(p.feeAmountTTC),
    0,
  );
  return Math.abs(gapCents) > parts.length ? gapCents / 100 : null;
}

/** Montants encaissés répartis : virés au propriétaire et gardés par l'agence. */
export function splitCollectedAmounts(
  payments: Array<{ amount: number | null; collectedByAgency?: boolean | null }>,
): { total: number; owner: number; agency: number } {
  let owner = 0;
  let agency = 0;
  for (const p of payments) {
    const cents = toCents(p.amount ?? 0);
    if (p.collectedByAgency) agency += cents;
    else owner += cents;
  }
  return { total: (owner + agency) / 100, owner: owner / 100, agency: agency / 100 };
}

/**
 * Somme due à l'agence (virement net négatif d'un compte rendu : l'agence a
 * gardé plus que le loyer) : pour chaque règlement agence d'une facture dont
 * le net attendu est négatif, la valeur absolue de ce net. À déduire du
 * résultat, comme une charge ; en euros.
 */
export function agencyDueAmount(
  payments: Array<{ collectedByAgency?: boolean | null; invoice?: { expectedNetAmount?: number | null } | null }>,
): number {
  let cents = 0;
  for (const p of payments) {
    const net = p.invoice?.expectedNetAmount;
    if (p.collectedByAgency && typeof net === "number" && net < 0) cents += -toCents(net);
  }
  return cents / 100;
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

/** Somme des règlements égale au virement, au centime près (en centimes entiers). */
/**
 * Montants égaux à un centime près, comparés en centimes entiers (jamais en
 * flottants : 1000,01 − 1000,00 dépasse 0,01 en virgule flottante). Tolérance
 * des rapprochements « à 0,01 € près », dont le virement d'une agence à un
 * centime du net attendu ajusté par l'arrondi d'un compte rendu.
 */
export function withinOneCent(a: number, b: number): boolean {
  return Math.abs(toCents(a) - toCents(b)) <= 1;
}

export function sumMatchesAmount(payments: Array<{ amount: number }>, amount: number): boolean {
  const sum = payments.reduce((s, p) => s + toCents(p.amount), 0);
  return Math.abs(sum - toCents(amount)) <= 1;
}

/**
 * Groupe unique de règlements d'un même compte rendu (au moins deux) dont la
 * somme égale le virement de l'agence, au centime près. Plusieurs groupes
 * possibles : aucun (choix laissé à l'utilisateur).
 */
export function findReportPaymentGroup<T extends GroupablePayment>(payments: T[], amount: number): T[] | null {
  const matching = reportPaymentGroupsMatching(payments, amount);
  return matching.length === 1 ? matching[0]! : null;
}

/** Tous les groupes d'un même compte rendu (au moins deux règlements) dont la somme égale le virement. */
export function reportPaymentGroupsMatching<T extends GroupablePayment>(payments: T[], amount: number): T[][] {
  const groups = new Map<string, T[]>();
  for (const payment of payments) {
    const key = reportPaymentGroupKey(payment);
    if (!key) continue;
    const list = groups.get(key) ?? [];
    list.push(payment);
    groups.set(key, list);
  }
  return [...groups.values()].filter((group) => group.length >= 2 && sumMatchesAmount(group, amount));
}
