import { prisma } from "@/lib/prisma";
import { agencyCollectionReference } from "@/lib/accounting-automation";

/**
 * Part d'un virement bancaire revenant à chaque locataire (règle du 17/12/2026,
 * anomalie A02 de l'audit paiements).
 *
 * Un compte locataire ne retient d'une transaction bancaire que ce qui lui a
 * été affecté, jamais le montant total du virement :
 *   - les rapprochements (`BankReconciliation.amount`) des paiements de ses factures ;
 *   - les reprises de solde débitrices (montant positif) de ce locataire soldées
 *     par ce virement (`TenantBalanceAdjustment.reconciledBankTransactionId`) ;
 *   - le reste non affecté (trop-perçu implicite) seulement si ce locataire est
 *     le SEUL bénéficiaire de la transaction. Dès que deux locataires partagent un
 *     virement, le surplus doit être attribué explicitement (reprise créditrice
 *     créée par `closeTransactionWithSurplusCredit`), sinon il n'est compté chez
 *     personne.
 *
 * Une reprise créditrice (montant négatif) rattachée au virement consomme son
 * montant sur la transaction mais n'entre pas dans la part bancaire : le crédit
 * est déjà porté par la reprise elle-même (comptée au signe brut dans le solde).
 */

export type ShareTransaction = { id: string; amount: number };
export type ShareReconciliation = {
  transactionId: string;
  amount: number | null;
  tenantId: string | null | undefined;
};
export type ShareAdjustment = {
  transactionId: string;
  tenantId: string;
  amount: number;
};

export type BankTransactionShare = {
  transactionId: string;
  amount: number;
  /** Total affecté (rapprochements + reprises, tous locataires confondus). */
  consumed: number;
  /** Part affectée explicitement à chaque locataire. */
  byTenant: Map<string, number>;
  /**
   * Virement d'agence pour des comptes rendus uniquement : un reste d'un
   * centime au plus est l'écart d'arrondi passé en 658 / 758 par l'écriture de
   * banque (net ajusté « Sur le net »), jamais un trop-perçu du locataire.
   */
  reportRounding?: boolean;
};

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function computeBankTransactionShares(
  transactions: ShareTransaction[],
  reconciliations: ShareReconciliation[],
  adjustments: ShareAdjustment[],
  reportTransactionIds: Set<string> = new Set(),
): Map<string, BankTransactionShare> {
  const shares = new Map<string, BankTransactionShare>();
  for (const tx of transactions) {
    if (shares.has(tx.id)) continue;
    shares.set(tx.id, {
      transactionId: tx.id,
      amount: Number(tx.amount),
      consumed: 0,
      byTenant: new Map(),
      reportRounding: reportTransactionIds.has(tx.id),
    });
  }
  for (const r of reconciliations) {
    const share = shares.get(r.transactionId);
    if (!share) continue;
    const amount = Number(r.amount ?? 0);
    share.consumed += amount;
    if (r.tenantId) share.byTenant.set(r.tenantId, (share.byTenant.get(r.tenantId) ?? 0) + amount);
  }
  for (const adj of adjustments) {
    const share = shares.get(adj.transactionId);
    if (!share) continue;
    const amount = Number(adj.amount);
    share.consumed += Math.abs(amount);
    const prev = share.byTenant.get(adj.tenantId) ?? 0;
    share.byTenant.set(adj.tenantId, prev + (amount > 0 ? amount : 0));
  }
  for (const share of shares.values()) {
    share.consumed = round2(share.consumed);
    for (const [tenantId, value] of share.byTenant) share.byTenant.set(tenantId, round2(value));
  }
  return shares;
}

/** Reste non affecté d'un virement (jamais négatif). */
export function unallocatedAmount(share: BankTransactionShare): number {
  const rest = Math.max(0, round2(share.amount - share.consumed));
  // Comparaison en centimes entiers (jamais en flottants).
  return share.reportRounding && Math.round(rest * 100) <= 1 ? 0 : rest;
}

/** Part du virement à porter au crédit du compte de ce locataire. */
export function tenantShareOfTransaction(share: BankTransactionShare, tenantId: string): number {
  if (share.amount <= 0) return 0;
  const allocated = share.byTenant.get(tenantId) ?? 0;
  const soleBeneficiary = share.byTenant.size === 1 && share.byTenant.has(tenantId);
  return round2(allocated + (soleBeneficiary ? unallocatedAmount(share) : 0));
}

/** Charge rapprochements et reprises de toutes les transactions données (tous locataires). */
/**
 * Virements d'agence de comptes rendus seulement (`BankTransactionShare.reportRounding`) :
 * transactions dont TOUS les rapprochements visent une facture encaissée par
 * l'agence (écriture `invoice:<id>:agence` de la société). Leur reste d'un
 * centime au plus est l'écart d'arrondi passé en 658 / 758 par l'écriture de
 * banque, jamais un trop-perçu du locataire.
 *
 * Fonction isolée pour être reprise telle quelle par le chargeur des entrées
 * du calcul des parts (lot trop-perçus : `loadBankTransactionShareInputs`),
 * qui doit passer son résultat à chaque appel de `computeBankTransactionShares`.
 * Le client est un paramètre : la lecture se fait dans la transaction de
 * l'appelant quand il en a une.
 */
export async function reportTransactionIdsOf(
  client: { journalEntry: { findMany: typeof prisma.journalEntry.findMany } },
  societyId: string,
  reconciliations: Array<{ transactionId: string; invoiceId: string | null | undefined }>,
): Promise<Set<string>> {
  const invoiceIds = [...new Set(reconciliations.map((r) => r.invoiceId).filter((id): id is string => Boolean(id)))];
  if (invoiceIds.length === 0) return new Set();
  const reportEntries = (await client.journalEntry.findMany({
    where: { societyId, reference: { in: invoiceIds.map(agencyCollectionReference) } },
    select: { reference: true },
  })) ?? [];
  const reportRefs = new Set(reportEntries.map((e) => e.reference));
  const allReport = new Map<string, boolean>();
  for (const r of reconciliations) {
    const isReport = Boolean(r.invoiceId && reportRefs.has(agencyCollectionReference(r.invoiceId)));
    allReport.set(r.transactionId, (allReport.get(r.transactionId) ?? true) && isReport);
  }
  return new Set([...allReport].filter(([, all]) => all).map(([id]) => id));
}

export async function loadBankTransactionShares(
  transactions: ShareTransaction[],
  societyId: string,
): Promise<Map<string, BankTransactionShare>> {
  const ids = [...new Set(transactions.map((t) => t.id))];
  if (ids.length === 0) return new Map();
  const [reconciliations, adjustments] = await Promise.all([
    prisma.bankReconciliation.findMany({
      where: { transactionId: { in: ids } },
      select: {
        transactionId: true,
        amount: true,
        payment: { select: { invoice: { select: { id: true, tenantId: true } } } },
      },
    }),
    prisma.tenantBalanceAdjustment.findMany({
      where: { reconciledBankTransactionId: { in: ids }, isReconciled: true },
      select: { reconciledBankTransactionId: true, tenantId: true, amount: true },
    }),
  ]);
  const reportTransactionIds = await reportTransactionIdsOf(
    prisma,
    societyId,
    (reconciliations ?? []).map((r) => ({ transactionId: r.transactionId, invoiceId: r.payment?.invoice?.id })),
  );
  return computeBankTransactionShares(
    transactions,
    (reconciliations ?? []).map((r) => ({
      transactionId: r.transactionId,
      amount: r.amount,
      tenantId: r.payment?.invoice?.tenantId,
    })),
    (adjustments ?? [])
      .filter((a): a is typeof a & { reconciledBankTransactionId: string } => Boolean(a.reconciledBankTransactionId))
      .map((a) => ({ transactionId: a.reconciledBankTransactionId, tenantId: a.tenantId, amount: Number(a.amount) })),
    reportTransactionIds,
  );
}
