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

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function computeBankTransactionShares(
  transactions: ShareTransaction[],
  reconciliations: ShareReconciliation[],
  adjustments: ShareAdjustment[],
): Map<string, BankTransactionShare> {
  const shares = new Map<string, BankTransactionShare>();
  for (const tx of transactions) {
    if (shares.has(tx.id)) continue;
    shares.set(tx.id, { transactionId: tx.id, amount: Number(tx.amount), consumed: 0, byTenant: new Map() });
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
  return Math.max(0, round2(share.amount - share.consumed));
}

/** Part du virement à porter au crédit du compte de ce locataire. */
export function tenantShareOfTransaction(share: BankTransactionShare, tenantId: string): number {
  if (share.amount <= 0) return 0;
  const allocated = share.byTenant.get(tenantId) ?? 0;
  const soleBeneficiary = share.byTenant.size === 1 && share.byTenant.has(tenantId);
  return round2(allocated + (soleBeneficiary ? unallocatedAmount(share) : 0));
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
