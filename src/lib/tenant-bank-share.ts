import { prisma } from "@/lib/prisma";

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
};

/**
 * Calcul en centimes entiers (relecture R19) : chaque montant est arrondi au
 * centime avant d'être additionné, si bien que le résultat ne dépend ni de
 * l'ordre des additions ni de l'imprécision du flottant. Pour des montants au
 * centime (cas normal), le résultat est identique à l'ancien arrondi final.
 */
export function toCents(value: number): number {
  return Math.round(value * 100);
}

export function computeBankTransactionShares(
  transactions: ShareTransaction[],
  reconciliations: ShareReconciliation[],
  adjustments: ShareAdjustment[],
): Map<string, BankTransactionShare> {
  const cents = new Map<string, { amount: number; consumed: number; byTenant: Map<string, number> }>();
  for (const tx of transactions) {
    if (cents.has(tx.id)) continue;
    cents.set(tx.id, { amount: Number(tx.amount), consumed: 0, byTenant: new Map() });
  }
  for (const r of reconciliations) {
    const share = cents.get(r.transactionId);
    if (!share) continue;
    const amount = toCents(Number(r.amount ?? 0));
    share.consumed += amount;
    if (r.tenantId) share.byTenant.set(r.tenantId, (share.byTenant.get(r.tenantId) ?? 0) + amount);
  }
  for (const adj of adjustments) {
    const share = cents.get(adj.transactionId);
    if (!share) continue;
    const amount = toCents(Number(adj.amount));
    share.consumed += Math.abs(amount);
    const prev = share.byTenant.get(adj.tenantId) ?? 0;
    share.byTenant.set(adj.tenantId, prev + (amount > 0 ? amount : 0));
  }
  const shares = new Map<string, BankTransactionShare>();
  for (const [id, c] of cents) {
    shares.set(id, {
      transactionId: id,
      amount: c.amount,
      consumed: c.consumed / 100,
      byTenant: new Map([...c.byTenant].map(([tenantId, value]) => [tenantId, value / 100])),
    });
  }
  return shares;
}

/** Reste non affecté d'un virement (jamais négatif), au centime. */
export function unallocatedAmount(share: BankTransactionShare): number {
  return Math.max(0, toCents(share.amount) - toCents(share.consumed)) / 100;
}

/** Part du virement à porter au crédit du compte de ce locataire, au centime. */
export function tenantShareOfTransaction(share: BankTransactionShare, tenantId: string): number {
  if (share.amount <= 0) return 0;
  const allocated = toCents(share.byTenant.get(tenantId) ?? 0);
  const soleBeneficiary = share.byTenant.size === 1 && share.byTenant.has(tenantId);
  return (allocated + (soleBeneficiary ? toCents(unallocatedAmount(share)) : 0)) / 100;
}

type ShareClient = Pick<typeof prisma, "bankReconciliation" | "tenantBalanceAdjustment">;

/**
 * Charge les données brutes des parts de virement (rapprochements et reprises
 * rapprochées, tous locataires). Exposé pour recalculer une part sans une
 * reprise donnée (nettoyage des trop-perçus, A592).
 */
export async function loadBankTransactionShareInputs(
  transactionIds: string[],
  client: ShareClient = prisma,
): Promise<{ reconciliations: ShareReconciliation[]; adjustments: Array<ShareAdjustment & { id: string }> }> {
  const ids = [...new Set(transactionIds)];
  if (ids.length === 0) return { reconciliations: [], adjustments: [] };
  const [reconciliations, adjustments] = await Promise.all([
    client.bankReconciliation.findMany({
      where: { transactionId: { in: ids } },
      select: {
        transactionId: true,
        amount: true,
        payment: { select: { invoice: { select: { tenantId: true } } } },
      },
    }),
    client.tenantBalanceAdjustment.findMany({
      where: { reconciledBankTransactionId: { in: ids }, isReconciled: true },
      select: { id: true, reconciledBankTransactionId: true, tenantId: true, amount: true },
    }),
  ]);
  return {
    reconciliations: (reconciliations ?? []).map((r) => ({
      transactionId: r.transactionId,
      amount: r.amount,
      tenantId: r.payment?.invoice?.tenantId,
    })),
    adjustments: (adjustments ?? [])
      .filter((a): a is typeof a & { reconciledBankTransactionId: string } => Boolean(a.reconciledBankTransactionId))
      .map((a) => ({ id: a.id, transactionId: a.reconciledBankTransactionId, tenantId: a.tenantId, amount: Number(a.amount) })),
  };
}

/** Charge rapprochements et reprises de toutes les transactions données (tous locataires). */
export async function loadBankTransactionShares(
  transactions: ShareTransaction[],
  client: ShareClient = prisma,
): Promise<Map<string, BankTransactionShare>> {
  const ids = [...new Set(transactions.map((t) => t.id))];
  if (ids.length === 0) return new Map();
  const inputs = await loadBankTransactionShareInputs(ids, client);
  return computeBankTransactionShares(transactions, inputs.reconciliations, inputs.adjustments);
}
