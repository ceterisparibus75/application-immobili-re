import { prisma } from "@/lib/prisma";
import { toCents } from "@/lib/money-cents";
import { isInvoiceInBalance } from "@/lib/balance-invoice-scope";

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
 *
 * Rapprochement vers une pièce hors solde (quittance, facture annulée ou en
 * brouillon, avoir d'une facture annulée — `balance-invoice-scope.ts`) :
 * décision du 18/12/2026 « Les ignorer » (relecture R25, D2). Il n'entre dans la
 * part d'AUCUN locataire (un virement de 400 € rapproché d'une facture et de sa
 * quittance ne compte jamais 800 €), mais il continue d'occuper son montant sur
 * le virement : il ne crée aucun reste non affecté, donc aucune affectation
 * automatique au seul bénéficiaire. Le locataire de cette pièce reste compté
 * comme bénéficiaire du virement, avec une part nulle (décision du 18/12/2026
 * « B reste bénéficiaire ») : virement de 1 500 €, 300 € rapprochés d'une facture
 * de A, 200 € d'une facture annulée de B, 1 000 € non rapprochés → A 300 €, B 0 €,
 * les 1 000 € ne vont à personne. Plus largement (décision du 18/12/2026
 * « Personne d'office ») : un virement qui porte au moins un rapprochement ignoré
 * ne donne de reste d'office à personne, même à un seul bénéficiaire ; ses
 * reprises et rapprochements comptés gardent leur montant. La somme ignorée est
 * signalée à régulariser sur la fiche du locataire ; rien n'est supprimé ni
 * réaffecté en base.
 */

export type ShareTransaction = { id: string; amount: number };
export type ShareReconciliation = {
  transactionId: string;
  amount: number | null;
  tenantId: string | null | undefined;
  /** Faux si le paiement rapproché appartient à une pièce hors solde (décision D2) : montant occupé, part de personne. */
  counted?: boolean;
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
   * Vrai si le virement porte au moins un rapprochement ignoré (pièce hors solde) :
   * son reste non affecté n'est alors attribué d'office à personne, même à un seul
   * bénéficiaire (décision du 18/12/2026 « Personne d'office »).
   */
  hasIgnored?: boolean;
};

// Calcul en centimes entiers (règle unique des soldes, `money-cents.ts`) : chaque
// montant est arrondi au centime avant d'être additionné.
export { toCents };

export function computeBankTransactionShares(
  transactions: ShareTransaction[],
  reconciliations: ShareReconciliation[],
  adjustments: ShareAdjustment[],
): Map<string, BankTransactionShare> {
  const cents = new Map<string, { amount: number; consumed: number; byTenant: Map<string, number>; hasIgnored: boolean }>();
  for (const tx of transactions) {
    if (cents.has(tx.id)) continue;
    cents.set(tx.id, { amount: Number(tx.amount), consumed: 0, byTenant: new Map(), hasIgnored: false });
  }
  for (const r of reconciliations) {
    const share = cents.get(r.transactionId);
    if (!share) continue;
    const amount = toCents(Number(r.amount ?? 0));
    share.consumed += amount;
    if (r.counted === false) {
      // Pièce hors solde : occupe le virement, part de personne. Le locataire reste
      // bénéficiaire du virement avec une part nulle (décision « B reste
      // bénéficiaire ») : le retrait d'un rapprochement invalide ne rend jamais un
      // autre locataire « seul bénéficiaire » du reste non affecté.
      if (r.tenantId && !share.byTenant.has(r.tenantId)) share.byTenant.set(r.tenantId, 0);
      share.hasIgnored = true;
      continue;
    }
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
      hasIgnored: c.hasIgnored,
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
  // Reste d'office au seul bénéficiaire, sauf si le virement porte un rapprochement
  // ignoré (décision « Personne d'office ») : ce reste n'est alors attribué à personne.
  const soleBeneficiary = !share.hasIgnored && share.byTenant.size === 1 && share.byTenant.has(tenantId);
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
        payment: {
          select: {
            invoice: {
              select: { tenantId: true, status: true, invoiceType: true, creditNoteFor: { select: { status: true } } },
            },
          },
        },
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
      counted: r.payment?.invoice ? isInvoiceInBalance(r.payment.invoice) : true,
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
