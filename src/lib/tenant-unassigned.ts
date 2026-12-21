import { signedBalance } from "./money-cents";

// Le compte ne reçoit pas forcément le reliquat de la transaction entière.
export function creditedUnassigned(
  flows: { id: string; transactionAmount: number }[],
  surplus: { id: string; unallocated: number; allocatedToTenant: number }[],
) {
  const credited = new Map(flows.map(flow => [flow.id, flow.transactionAmount]));
  return signedBalance(surplus.map(payment => Math.max(0,
    Math.min(payment.unallocated, (credited.get(payment.id) ?? 0) - payment.allocatedToTenant))));
}
