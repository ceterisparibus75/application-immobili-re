import { Prisma } from "@/generated/prisma/client";

/**
 * Verrous de ligne des encaissements (règle du 17/12/2026, anomalies A01, A03
 * et A05 de l'audit paiements).
 *
 * Toute écriture qui consomme le reste dû d'une facture ou le reste disponible
 * d'une transaction bancaire se fait dans une `prisma.$transaction` qui :
 *   1. verrouille d'abord la transaction bancaire, puis les factures, toujours
 *      dans cet ordre et les factures triées par identifiant (pas d'interblocage) ;
 *   2. relit sous verrou le reste disponible et le reste dû ;
 *   3. refuse (PaymentConflictError, transaction annulée) si l'opération dépasse.
 * Deux demandes simultanées sont ainsi sérialisées : la seconde voit ce que la
 * première a enregistré. Un contrôle fait avant la transaction ne suffit pas.
 */

export class PaymentConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PaymentConflictError";
  }
}

type RawClient = Pick<Prisma.TransactionClient, "$queryRaw">;

export type LockedBankTransaction = {
  id: string;
  amount: number;
  isReconciled: boolean;
  journalEntryId: string | null;
};

/** Verrouille la transaction bancaire et renvoie son état relu sous verrou. */
export async function lockBankTransaction(
  tx: RawClient & Pick<Prisma.TransactionClient, "bankTransaction">,
  transactionId: string,
): Promise<LockedBankTransaction> {
  await tx.$queryRaw`SELECT "id" FROM "BankTransaction" WHERE "id" = ${transactionId} FOR UPDATE`;
  const row = await tx.bankTransaction.findFirst({
    where: { id: transactionId },
    select: { id: true, amount: true, isReconciled: true, journalEntryId: true },
  });
  if (!row) throw new PaymentConflictError("Transaction bancaire introuvable");
  return {
    id: row.id,
    amount: Number(row.amount),
    isReconciled: row.isReconciled === true,
    journalEntryId: row.journalEntryId ?? null,
  };
}

/** Verrouille les factures (ordre stable par identifiant). */
export async function lockInvoices(tx: RawClient, invoiceIds: string[]): Promise<void> {
  const ids = [...new Set(invoiceIds)].sort();
  if (ids.length === 0) return;
  await tx.$queryRaw`
    SELECT "id" FROM "Invoice" WHERE "id" IN (${Prisma.join(ids)}) ORDER BY "id" FOR UPDATE`;
}

/**
 * Montant déjà affecté d'une transaction bancaire, relu (à appeler sous verrou) :
 * rapprochements de paiements + reprises de solde rapprochées (valeur absolue).
 */
export async function bankTransactionConsumed(
  tx: Pick<Prisma.TransactionClient, "bankReconciliation" | "tenantBalanceAdjustment">,
  transactionId: string,
  options: { excludeAdjustmentId?: string } = {},
): Promise<number> {
  const [reconciled, adjustments] = await Promise.all([
    tx.bankReconciliation.aggregate({ where: { transactionId }, _sum: { amount: true } }),
    tx.tenantBalanceAdjustment.findMany({
      where: {
        reconciledBankTransactionId: transactionId,
        isReconciled: true,
        ...(options.excludeAdjustmentId ? { id: { not: options.excludeAdjustmentId } } : {}),
      },
      select: { amount: true },
    }),
  ]);
  const adjSum = (adjustments ?? []).reduce((sum, a) => sum + Math.abs(Number(a.amount)), 0);
  return Math.round((Number(reconciled?._sum?.amount ?? 0) + adjSum) * 100) / 100;
}
