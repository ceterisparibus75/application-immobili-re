"use server";

import { SUPPLIER_INVOICE_EDITABLE_STATUSES } from "@/lib/supplier-invoice-editing";
import { prisma } from "@/lib/prisma";
import { requireSocietyActionContext } from "@/lib/action-society";
import { eligibleBankApprover, approvalFields, dualApprovalEnabled } from "@/lib/bank-approval";
import { maskedFromEncrypted, verifyUserPassword } from "@/lib/bank-change";
import { getFullSession } from "@/lib/auth-session";

const fields = { ...approvalFields, pendingIbanEncrypted: true, pendingBankEffectiveAt: true, pendingBankAlertSentAt: true } as const;

export async function bankRequests(societyId: string) {
  if (!dualApprovalEnabled()) return [];
  const { userId } = await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "banque", permission: "read" });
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
      request: row.pendingBankRequestId, owner, supplierId: undefined,
      title: owner ? "Propriétaire · " + row.label : "Société · " + row.name,
      iban: maskedFromEncrypted(row.pendingIbanEncrypted) ?? "Retrait",
      earliest: ready ? row.pendingBankEffectiveAt.toISOString() : null,
      approved: !!row.pendingBankApprovedBy, mine: row.pendingBankRequestedBy === userId,
    });
  }
  const suppliers = await prisma.supplierInvoice.findMany({
    where: { societyId, pendingBankRequestId: { not: null }, status: { in: [...SUPPLIER_INVOICE_EDITABLE_STATUSES] } },
    select: { id: true, reference: true, pendingBankRequestId: true, pendingBankApprovedBy: true,
      pendingBankRequestedBy: true, pendingBankAlertSentAt: true, pendingBankEffectiveAt: true, pendingIbanEncrypted: true },
  });
  for (const row of suppliers) {
    if (!row.pendingBankRequestId || !row.pendingBankEffectiveAt) continue;
    result.push({
      request: row.pendingBankRequestId, owner: false, supplierId: row.id,
      title: "Facture fournisseur · " + (row.reference || row.id),
      iban: maskedFromEncrypted(row.pendingIbanEncrypted) ?? "Retrait",
      earliest: row.pendingBankAlertSentAt ? row.pendingBankEffectiveAt.toISOString() : null,
      approved: !!row.pendingBankApprovedBy, mine: row.pendingBankRequestedBy === userId,
    });
  }
  return result;
}

export async function approveBankRequest(societyId: string, request: string, owner: boolean, password: string, supplierId?: string) {
  const { userId } = await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "banque", permission: "write" });
  if (!dualApprovalEnabled()) return "Double approbation non activée.";
  const session = await getFullSession();
  if (!session?.twoFactorVerified || session.user.id !== userId)
    return "Reconnectez-vous avec la double authentification.";
  if (typeof request !== "string" || !request || typeof password !== "string") return "Demande invalide.";
  const check = await verifyUserPassword(userId, password);
  if (check) return check;
  const society = await prisma.society.findUniqueOrThrow({ where: { id: societyId }, select: { proprietaireId: true } });
  if (supplierId !== undefined && (owner || typeof supplierId !== "string" || !supplierId)) return "Demande invalide.";
  const id = supplierId ?? (owner ? society.proprietaireId : societyId);
  if (!id || !await eligibleBankApprover(userId, societyId, owner ? id : undefined))
    return "Un administrateur rattaché depuis au moins 48 h avec double authentification est requis.";
  return prisma.$transaction(async tx => {
    const where = {
      id, pendingBankRequestId: request, pendingBankRequestedBy: { not: userId },
      pendingBankAlertSentAt: { not: null }, pendingBankEffectiveAt: { not: null }, pendingBankApprovedBy: null,
    };
    const data = { pendingBankApprovedBy: userId, pendingBankApprovalSociety: societyId };
    const result = supplierId ? await tx.supplierInvoice.updateMany({
      where: { ...where, societyId, status: { in: [...SUPPLIER_INVOICE_EDITABLE_STATUSES] } },
      data: { pendingBankApprovedBy: userId },
    }) : owner ? await tx.proprietaire.updateMany({ where, data }) : await tx.society.updateMany({ where, data });
    if (result.count !== 1) return "Demande indisponible ou déjà traitée. Le demandeur ne peut pas approuver.";
    await tx.auditLog.create({ data: { societyId, userId, action: "UPDATE", entity: supplierId ? "SupplierInvoice" : owner ? "Proprietaire" : "Society",
      entityId: id, details: { event: "BANK_CHANGE_APPROVED", request } } });
    return null;
  });
}
