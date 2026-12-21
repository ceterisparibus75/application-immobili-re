import { dualApprovalEnabled, eligibleBankApprover } from "./bank-approval";
import { prisma } from "@/lib/prisma";
import { BANK_CHANGE_DELAY_MS, sendBankChangeAlerts } from "./bank-change";
import { SUPPLIER_INVOICE_EDITABLE_STATUSES } from "./supplier-invoice-editing";

const editable = { in: [...SUPPLIER_INVOICE_EDITABLE_STATUSES] };
const select = { id: true, societyId: true, reference: true, pendingBankRequestId: true, pendingBankApprovedBy: true, supplierIbanEncrypted: true,
  pendingIbanEncrypted: true, pendingBankRequestedBy: true, pendingBankEffectiveAt: true };

export const clearSupplierRequest = {
  pendingBankRequestId: null, pendingBankApprovedBy: null, pendingBankAlertSentAt: null, pendingBankRequestedBy: null,
  pendingIbanEncrypted: null, pendingBankEffectiveAt: null,
};

export async function alertSupplierRequest(societyId: string, id: string, request: string, now = new Date()) {
  const where = { id, societyId, status: editable, pendingBankRequestId: request, pendingBankAlertSentAt: null };
  const row = await prisma.supplierInvoice.findFirst({ where, select });
  if (!row) return false;
  const accepted = await sendBankChangeAlerts({
    holder: { kind: "society", id: societyId, supplierInvoiceId: id, label: "Facture fournisseur " + row.reference },
    event: "pending", oldIbanEncrypted: row.supplierIbanEncrypted, newIbanEncrypted: row.pendingIbanEncrypted,
    actorUserId: row.pendingBankRequestedBy, effectiveAt: new Date(+now + BANK_CHANGE_DELAY_MS),
  });
  if (!accepted) return false;
  const sent = new Date(Math.max(+now, Date.now()));
  return (await prisma.supplierInvoice.updateMany({ where, data: {
    pendingBankAlertSentAt: sent, pendingBankEffectiveAt: new Date(+sent + BANK_CHANGE_DELAY_MS),
  } })).count === 1;
}

export async function processSupplierRequests(now = new Date()) {
  let failed = 0, applied = 0, realerted = 0;
  const dual = dualApprovalEnabled();
  const rows = await prisma.supplierInvoice.findMany({
    where: { status: editable, pendingBankRequestId: { not: null }, OR: [
      { pendingBankAlertSentAt: null, pendingBankEffectiveAt: { lte: new Date(+now + BANK_CHANGE_DELAY_MS - 600000) } },
      { ...(dual && { pendingBankApprovedBy: { not: null } }), pendingBankAlertSentAt: { not: null }, pendingBankEffectiveAt: { lte: now } },
    ] }, select: { ...select, pendingBankAlertSentAt: true }, orderBy: { pendingBankEffectiveAt: "asc" }, take: 200,
  });
  for (const row of rows) {
    try {
      if (!row.pendingBankAlertSentAt) {
        if (await alertSupplierRequest(row.societyId, row.id, row.pendingBankRequestId!, now)) realerted++;
        else failed++;
        continue;
      }
      if (dual && (!row.pendingBankApprovedBy || !row.pendingBankRequestedBy ||
          row.pendingBankApprovedBy === row.pendingBankRequestedBy ||
          !await eligibleBankApprover(row.pendingBankApprovedBy, row.societyId))) {
        failed++;
        continue;
      }
      const updated = await prisma.supplierInvoice.updateMany({
        where: { id: row.id, societyId: row.societyId, status: editable, pendingBankRequestId: row.pendingBankRequestId,
          pendingBankApprovedBy: row.pendingBankApprovedBy, pendingBankRequestedBy: row.pendingBankRequestedBy,
          pendingIbanEncrypted: row.pendingIbanEncrypted,
          pendingBankEffectiveAt: row.pendingBankEffectiveAt, pendingBankAlertSentAt: row.pendingBankAlertSentAt },
        data: { ...clearSupplierRequest, supplierIbanEncrypted: row.pendingIbanEncrypted, supplierIbanSetBy: row.pendingBankRequestedBy },
      });
      if (!updated.count) continue;
      applied++;
      const notified = await sendBankChangeAlerts({
        holder: { kind: "society", id: row.societyId, supplierInvoiceId: row.id, label: "Facture fournisseur " + row.reference },
        event: "applied", oldIbanEncrypted: row.supplierIbanEncrypted, newIbanEncrypted: row.pendingIbanEncrypted,
        actorUserId: null, effectiveAt: now,
      });
      if (!notified) failed++;
    } catch { failed++; }
  }
  return { failed, applied, realerted };
}
