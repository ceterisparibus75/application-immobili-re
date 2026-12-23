"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/permissions";
import { createAuditLog } from "@/lib/audit";
import type { ActionResult } from "@/actions/society";
import { requireSocietyActionContext, UnauthenticatedActionError } from "@/lib/action-society";
import { parseInsuranceExpiry } from "@/lib/tenant-insurance";

/**
 * Le gestionnaire saisit ou corrige l'échéance de l'attestation d'assurance
 * déposée par le locataire (17/12/2026), depuis la fiche du locataire.
 * Mêmes contrôles que le dépôt du portail (`parseInsuranceExpiry`) ; rôle
 * GESTIONNAIRE au moins ; locataire de la société ; une attestation doit exister.
 * La date de dernière relance est remise à zéro : les relances repartent de la
 * nouvelle échéance.
 */
export async function setTenantInsuranceExpiry(
  societyId: string,
  tenantId: string,
  expiresAt: string,
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "locataires", permission: "write" });

    const expiry = parseInsuranceExpiry(expiresAt);
    if (!expiry.ok) return { success: false, error: expiry.error };

    const tenant = await prisma.tenant.findFirst({
      where: { id: tenantId, societyId, deletedAt: null },
      select: { id: true, insuranceUploadedAt: true, insuranceExpiresAt: true },
    });
    if (!tenant) return { success: false, error: "Locataire introuvable" };
    if (!tenant.insuranceUploadedAt) {
      return { success: false, error: "Aucune attestation d'assurance déposée par ce locataire." };
    }

    const { count } = await prisma.tenant.updateMany({
      where: { id: tenant.id, societyId, insuranceUploadedAt: { not: null } },
      data: { insuranceExpiresAt: expiry.date, insuranceReminderSentAt: null },
    });
    if (count !== 1) {
      return { success: false, error: "Aucune attestation d'assurance déposée par ce locataire." };
    }

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Tenant",
      entityId: tenant.id,
      details: {
        field: "insuranceExpiresAt",
        previous: tenant.insuranceExpiresAt?.toISOString() ?? null,
        next: expiry.date.toISOString(),
      },
    });

    revalidatePath(`/locataires/${tenant.id}`);
    revalidatePath("/locataires");
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError || error instanceof ForbiddenError) {
      return { success: false, error: error.message };
    }
    console.error("[setTenantInsuranceExpiry]", error);
    return { success: false, error: "Erreur lors de l'enregistrement de l'échéance" };
  }
}
