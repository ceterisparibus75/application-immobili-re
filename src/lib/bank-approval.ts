import { prisma } from "@/lib/prisma";
import { recentAdminRefusal } from "@/lib/security-alerts";

// Activation explicite uniquement après nomination de deux administrateurs par périmètre.
export function dualApprovalEnabled() {
  return process.env.MYGESTIA_BANK_DUAL_APPROVAL === "enabled";
}

export const approvalFields = {
  pendingBankRequestId: true, pendingBankRequestedBy: true,
  pendingBankApprovedBy: true, pendingBankApprovalSociety: true,
} as const;

export async function eligibleBankApprover(userId: string, societyId: string, ownerId?: string) {
  const member = await prisma.userSociety.findFirst({
    where: { userId, societyId, role: { in: ["ADMIN_SOCIETE", "SUPER_ADMIN"] },
      user: { isActive: true, twoFactorEnabled: true },
      ...(ownerId ? { society: { proprietaireId: ownerId } } : {}) },
    select: { id: true },
  });
  return !!member && !(await recentAdminRefusal(userId, societyId));
}

export async function approvalStillValid(row: {
  id: string; pendingBankRequestId: string | null; pendingBankRequestedBy: string | null;
  pendingBankApprovedBy: string | null; pendingBankApprovalSociety: string | null;
}, owner: boolean) {
  const { pendingBankApprovedBy: approver, pendingBankRequestedBy: requester, pendingBankApprovalSociety: scope } = row;
  if (!row.pendingBankRequestId || !scope || !requester || !approver || approver === requester) return false;
  if (!owner && scope !== row.id) return false;
  if (!(await eligibleBankApprover(approver, scope, owner ? row.id : undefined))) return false;
  if (owner) {
    return !!await prisma.proprietaire.findFirst({ where: { id: row.id, userId: requester, user: { isActive: true } }, select: { id: true } });
  }
  return !!await prisma.society.findFirst({
    where: { id: scope, OR: [{ ownerId: requester }, { proprietaire: { userId: requester } },
      { userSocieties: { some: { userId: requester, role: { in: ["ADMIN_SOCIETE", "SUPER_ADMIN"] }, user: { isActive: true } } } }] },
    select: { id: true },
  });
}
