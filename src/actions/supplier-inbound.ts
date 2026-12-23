"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/permissions";
import { requireSocietyActionContext, UnauthenticatedActionError } from "@/lib/action-society";
import { createAuditLog } from "@/lib/audit";
import type { ActionResult } from "@/actions/society";
import { createInboundImportDeps, importInboundAttachment, INBOUND_PROCESSING_STALE_MS } from "@/lib/supplier-inbound-import";

/**
 * Reprise manuelle d'une pièce jointe reçue par courriel et restée en erreur
 * (A225) — écran Banque › Factures fournisseurs. Sans limite d'essais ; une
 * pièce importée ou écartée n'est jamais retraitée (réservation conditionnelle
 * dans `importInboundAttachment`).
 */
export async function retrySupplierInboundAttachment(
  societyId: string,
  attachmentId: string,
): Promise<ActionResult<{ status: string; invoiceId?: string | null }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "charges", permission: "write" });

    const attachment = await prisma.supplierInboundAttachment.findFirst({
      where: { id: attachmentId, societyId },
      select: { id: true, status: true, lastAttemptAt: true, fileName: true },
    });
    if (!attachment) return { success: false, error: "Pièce jointe introuvable" };
    if (attachment.status === "IMPORTED") return { success: false, error: "Cette pièce a déjà été importée." };
    if (attachment.status === "IGNORED") return { success: false, error: "Cette pièce n'est pas un PDF : elle ne peut pas être importée." };
    if (
      attachment.status === "PROCESSING" &&
      attachment.lastAttemptAt &&
      Date.now() - attachment.lastAttemptAt.getTime() < INBOUND_PROCESSING_STALE_MS
    ) {
      return { success: false, error: "Import déjà en cours pour cette pièce : réessayez dans quelques minutes." };
    }

    const result = await importInboundAttachment(attachment.id, createInboundImportDeps());

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "SupplierInboundAttachment",
      entityId: attachment.id,
      details: { event: "SUPPLIER_INBOUND_MANUAL_RETRY", status: result.status, invoiceId: result.invoiceId ?? null, error: result.error ?? null },
    });
    revalidatePath("/banque/factures-fournisseurs");

    if (result.status === "IMPORTED") return { success: true, data: { status: result.status, invoiceId: result.invoiceId } };
    return { success: false, error: result.error ?? "L'import a de nouveau échoué." };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[retrySupplierInboundAttachment]", error);
    return { success: false, error: "Erreur lors de la reprise de la pièce jointe" };
  }
}
