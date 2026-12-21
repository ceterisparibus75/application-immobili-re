import { dualApprovalEnabled } from "@/lib/bank-approval";
import { SUPPLIER_INVOICE_EDITABLE_STATUSES } from "@/lib/supplier-invoice-editing";
import { prisma } from "@/lib/prisma";



// Signal binaire pour le contrôle extérieur. Ne jamais publier les volumes ni les identifiants.
export async function check() {
  const headers = { "Cache-Control": "no-store" };
  const failed = () => new Response(null, { status: 503, headers });
  try {
    const now = Date.now();
    const last = await prisma.bankJobStatus.findUnique({ where: { id: "hourly" } });
    if (!last?.healthy || now - last.checkedAt.getTime() > 90 * 60000) return failed();
    const where = { OR: [
      { pendingBankAlertSentAt: null, pendingBankEffectiveAt: { lte: new Date(now + 48 * 3600000 - 600000) } },
      { ...(dualApprovalEnabled() && { pendingBankApprovedBy: { not: null } }), pendingBankEffectiveAt: { lt: new Date(now - 90 * 60000) } },
    ] };
    const pending = await Promise.all([
      prisma.supplierInvoice.findFirst({ where: {
        status: { in: [...SUPPLIER_INVOICE_EDITABLE_STATUSES] }, pendingBankRequestId: { not: null },
        OR: [{ pendingBankAlertSentAt: null, pendingBankEffectiveAt: { lte: new Date(now + 48 * 3600000 - 600000) } },
          { ...(dualApprovalEnabled() && { pendingBankApprovedBy: { not: null } }), pendingBankEffectiveAt: { lt: new Date(now - 90 * 60000) } }],
      }, select: { id: true } }),
      prisma.society.findFirst({ where, select: { id: true } }),
      prisma.proprietaire.findFirst({ where, select: { id: true } }),
    ]);
    return pending.some(Boolean) ? failed() : new Response(null, { status: 204, headers });
  } catch { return failed(); }
}
