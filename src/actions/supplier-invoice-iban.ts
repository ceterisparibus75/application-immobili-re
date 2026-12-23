"use server";
import { verifyUserPassword } from "@/lib/bank-change";
import { dualApprovalEnabled, eligibleBankApprover } from "@/lib/bank-approval";
import { prisma } from "@/lib/prisma";

import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/actions/society";
import { requireSocietyActionContext, UnauthenticatedActionError } from "@/lib/action-society";
import { ForbiddenError } from "@/lib/permissions";
import { createAuditLog } from "@/lib/audit";
import { acknowledgeSupplierInvoiceIban, checkSupplierInvoiceIban } from "@/lib/supplier-iban-check";

/**
 * Confirme l'IBAN d'une facture fournisseur qui diffère de ceux déjà connus
 * pour ce fournisseur (après vérification par un autre canal). Débloque le
 * virement SEPA / Qonto pour cet IBAN précis.
 */
export async function confirmSupplierInvoiceIban(
  societyId: string,
  invoiceId: string,
  currentPassword?: string
): Promise<ActionResult<void>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "charges", permission: "write" });

    const refusal = await verifyUserPassword(context.userId, currentPassword);
    if (refusal) return { success: false, error: refusal };
    const row = await prisma.supplierInvoice.findFirst({
      where: { id: invoiceId, societyId, pendingBankRequestId: null },
      select: { supplierIbanEncrypted: true, supplierIbanSetBy: true },
    });
    if (!row?.supplierIbanEncrypted) return { success: false, error: "IBAN absent ou en cours de modification" };
    if (dualApprovalEnabled() && (!row.supplierIbanSetBy || row.supplierIbanSetBy === context.userId ||
        !await eligibleBankApprover(context.userId, societyId)))
      return { success: false, error: "Un administrateur distinct doit confirmer cet IBAN." };
    const check = await checkSupplierInvoiceIban(societyId, invoiceId);
    if (check.status !== "MISMATCH" || check.acknowledged) return { success: false, error: "Aucun IBAN à confirmer sur cette facture" };

    const saved = await acknowledgeSupplierInvoiceIban(societyId, invoiceId, context.userId, row.supplierIbanEncrypted);
    if (!saved) return { success: false, error: "L'IBAN a changé entre-temps : rechargez la page et vérifiez-le à nouveau" };

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "SupplierInvoice",
      entityId: invoiceId,
      details: { event: "IBAN_CONFIRMED", iban: check.currentMasked, previous: check.knownMasked },
    });

    revalidatePath(`/banque/factures-fournisseurs/${invoiceId}`);
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[confirmSupplierInvoiceIban]", error);
    return { success: false, error: "Erreur lors de la confirmation de l'IBAN" };
  }
}
