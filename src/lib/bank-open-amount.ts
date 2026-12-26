import { prisma } from "@/lib/prisma";
import { toCents } from "@/lib/money-cents";

type Transaction = { id: string; amount: number; reconciliations: { amount: number }[] };

// Même consommation que bankTransactionConsumed, groupée pour les listes.
export async function loadOpenBankAmounts(societyId: string, rows: Transaction[]) {
  const used = new Map<string, number>();
  for (let i = 0; i < rows.length; i += 500) {
    const adjustments = await prisma.tenantBalanceAdjustment.findMany({
      where: { societyId, isReconciled: true, reconciledBankTransactionId: { in: rows.slice(i, i + 500).map(r => r.id) } },
      select: { reconciledBankTransactionId: true, amount: true },
    });
    for (const { reconciledBankTransactionId: id, amount } of adjustments) {
      if (id) used.set(id, (used.get(id) ?? 0) + Math.abs(toCents(amount)));
    }
  }
  return (row: Transaction) => {
    const allocated = row.reconciliations.reduce((sum, r) => sum + toCents(r.amount), used.get(row.id) ?? 0);
    const remaining = Math.sign(row.amount) * Math.max(0, Math.abs(toCents(row.amount)) - allocated);
    return { allocated, remaining };
  };
}
