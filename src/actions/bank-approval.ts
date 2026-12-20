"use server";

import { prisma } from "@/lib/prisma";
import { requireSocietyActionContext } from "@/lib/action-society";
import { eligibleBankApprover, approvalFields, dualApprovalEnabled } from "@/lib/bank-approval";
import { maskedFromEncrypted, verifyUserPassword } from "@/lib/bank-change";
import { getFullSession } from "@/lib/auth-session";

const fields = { ...approvalFields, pendingIbanEncrypted: true, pendingBankEffectiveAt: true, pendingBankAlertSentAt: true } as const;

export async function bankRequests(societyId: string) {
  if (!dualApprovalEnabled()) return [];
  const { userId } = await requireSocietyActionContext(societyId, "ADMIN_SOCIETE");
  const society = await prisma.society.findUniqueOrThrow({
    where: { id: societyId }, select: { id: true, name: true, ...fields,
      proprietaire: { select: { id: true, label: true, ...fields } } },
  });
  const result = [];
  for (const row of [society, society.proprietaire]) {
    if (!row?.pendingBankEffectiveAt || !row.pendingBankRequestId) continue;
    const owner = "label" in row;
    const ready = !!row.pendingBankAlertSentAt;
    result.push({
      request: row.pendingBankRequestId, owner,
      title: owner ? "Propriétaire · " + row.label : "Société · " + row.name,
      iban: maskedFromEncrypted(row.pendingIbanEncrypted) ?? "Retrait",
      earliest: ready ? row.pendingBankEffectiveAt.toISOString() : null,
      approved: !!row.pendingBankApprovedBy, mine: row.pendingBankRequestedBy === userId,
    });
  }
  return result;
}

export async function approveBankRequest(societyId: string, request: string, owner: boolean, password: string) {
  const { userId } = await requireSocietyActionContext(societyId, "ADMIN_SOCIETE");
  if (!dualApprovalEnabled()) return "Double approbation non activée.";
  const session = await getFullSession();
  if (!session?.twoFactorVerified || session.user.id !== userId)
    return "Reconnectez-vous avec la double authentification.";
  if (typeof request !== "string" || !request || typeof password !== "string") return "Demande invalide.";
  const check = await verifyUserPassword(userId, password);
  if (check) return check;
  const society = await prisma.society.findUniqueOrThrow({ where: { id: societyId }, select: { proprietaireId: true } });
  const id = owner ? society.proprietaireId : societyId;
  if (!id || !await eligibleBankApprover(userId, societyId, owner ? id : undefined))
    return "Un administrateur rattaché depuis au moins 48 h avec double authentification est requis.";
  return prisma.$transaction(async tx => {
    const where = {
      id, pendingBankRequestId: request, pendingBankRequestedBy: { not: userId },
      pendingBankAlertSentAt: { not: null }, pendingBankEffectiveAt: { not: null }, pendingBankApprovedBy: null,
    };
    const data = { pendingBankApprovedBy: userId, pendingBankApprovalSociety: societyId };
    const result = owner ? await tx.proprietaire.updateMany({ where, data }) : await tx.society.updateMany({ where, data });
    if (result.count !== 1) return "Demande indisponible ou déjà traitée. Le demandeur ne peut pas approuver.";
    await tx.auditLog.create({ data: { societyId, userId, action: "UPDATE", entity: owner ? "Proprietaire" : "Society",
      entityId: id, details: { event: "BANK_CHANGE_APPROVED", request } } });
    return null;
  });
}
