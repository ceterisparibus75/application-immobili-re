"use server";

import { randomUUID } from "crypto";
import { createAuditLog } from "@/lib/audit";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/permissions";
import {
  getOptionalSocietyActionContext,
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import type { ActionResult } from "@/actions/society";
import {
  upsertSupplierInboxConfigSchema,
  type UpsertSupplierInboxConfigInput,
} from "@/validations/supplier-invoice";

// ─── Upsert de la config inbox ────────────────────────────────────────────────

export async function upsertSupplierInboxConfig(
  societyId: string,
  input: UpsertSupplierInboxConfigInput
): Promise<ActionResult<{ id: string; inboxEmail: string }>> {
  try {
    await requireSocietyActionContext(societyId, "ADMIN_SOCIETE");

    const parsed = upsertSupplierInboxConfigSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }

    const existing = await prisma.supplierInboxConfig.findUnique({
      where: { societyId },
    });

    if (existing) {
      const updated = await prisma.supplierInboxConfig.update({
        where: { societyId },
        data: {
          notifyEmails: parsed.data.notifyEmails,
          isActive: parsed.data.isActive,
        },
      });

      revalidatePath("/parametres/facturation");
      return { success: true, data: { id: updated.id, inboxEmail: updated.inboxEmail } };
    }

    // Création d'une nouvelle config
    const inboxSlug = randomUUID().replaceAll("-", "");
    const inboxEmail = `factures-${inboxSlug}@inbox.mygestia.immo`;

    const created = await prisma.supplierInboxConfig.create({
      data: {
        societyId,
        inboxSlug,
        inboxEmail,
        notifyEmails: parsed.data.notifyEmails,
        isActive: parsed.data.isActive,
      },
    });

    revalidatePath("/parametres/facturation");
      return { success: true, data: { id: created.id, inboxEmail: created.inboxEmail } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[upsertSupplierInboxConfig]", error);
    return { success: false, error: "Erreur lors de la mise à jour de la configuration" };
  }
}

// ─── Lecture de la config (sans le hash secret) ───────────────────────────────

export async function getSupplierInboxConfig(
  societyId: string
): Promise<{
  id: string;
  inboxEmail: string;
  inboxSlug: string;
  isActive: boolean;
  notifyEmails: string[];
} | null> {
  try {
    if (!(await getOptionalSocietyActionContext(societyId, "ADMIN_SOCIETE"))) return null;

    const config = await prisma.supplierInboxConfig.findUnique({
      where: { societyId },
      select: {
        id: true,
        inboxEmail: true,
        inboxSlug: true,
        isActive: true,
        notifyEmails: true,
        // webhookSecretHash intentionnellement exclu
      },
    });

    return config;
  } catch (error) {
    console.error("[getSupplierInboxConfig]", error);
    return null;
  }
}

// La signature du webhook Resend est vérifiée par Svix avant tout enregistrement.
export async function reviewInbound(societyId: string, id: string, decision: string) {
  const { userId } = await requireSocietyActionContext(societyId, "ADMIN_SOCIETE");
  if (!["once", "trust", "reject"].includes(decision)) throw new Error("Choix invalide");
  const changed = await prisma.$transaction(async tx => {
    const where = { id, societyId, senderReviewRequired: true, status: "RECEIVED" as const };
    const row = await tx.supplierInboundAttachment.findFirst({ where, select: { senderEmail: true, inboxEmail: true } });
    if (!row) return false;
    const updated = await tx.supplierInboundAttachment.updateMany({ where, data: {
      senderReviewRequired: false, status: decision === "reject" ? "IGNORED" : "RECEIVED",
    } });
    if (!updated.count) return false;
    if (decision === "trust" && row.senderEmail) {
      await tx.supplierInboxConfig.updateMany({
        where: { societyId, inboxEmail: row.inboxEmail, isActive: true, NOT: { trustedSenders: { has: row.senderEmail } } },
        data: { trustedSenders: { push: row.senderEmail } },
      });
    }
    return true;
  });
  if (changed) await createAuditLog({ societyId, userId, entity: "SupplierInboundAttachment", entityId: id, action: "UPDATE", details: { decision } });
  revalidatePath("/banque/factures-fournisseurs");
}

export async function revokeSender(societyId: string, sender: string) {
  const { userId } = await requireSocietyActionContext(societyId, "ADMIN_SOCIETE");
  await prisma.$executeRaw`UPDATE "SupplierInboxConfig" SET "trustedSenders" = array_remove("trustedSenders", ${sender}) WHERE "societyId" = ${societyId}`;
  await createAuditLog({ societyId, userId, action: "UPDATE", entity: "SupplierInboxConfig", entityId: societyId, details: { event: "SENDER_REMOVED" } });
  revalidatePath("/banque/factures-fournisseurs");
}
