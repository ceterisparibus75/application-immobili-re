import { unallocatedAmount, type BankTransactionShare } from "./tenant-bank-share";

export function tenantResidual(share?: BankTransactionShare) {
  if (!share || share.hasIgnored || share.reportRounding || share.consumed <= 0 ||
      share.byTenant.size !== 1 || share.amount <= 0) return null;
  const [tenantId] = share.byTenant.keys();
  const amount = unallocatedAmount(share);
  return tenantId && amount > 0 ? { tenantId, amount } : null;
}
