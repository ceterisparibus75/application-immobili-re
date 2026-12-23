"use server";

import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/permissions";
import { createAuditLog } from "@/lib/audit";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/actions/society";
import {
  getOptionalSocietyActionContext,
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import { revalidateSocietyAnalytics } from "@/lib/revalidate-analytics";
import { ANONYMIZED_LABEL, NOT_ANONYMIZED_TENANT_FILTER, isAnonymizedEmail } from "@/lib/rgpd-anonymize";
import { escapeLikeWildcards } from "@/lib/prisma-like";

/*
 * Restauration d'un locataire archivé (décision du 16/12/2026, suite de l'audit A369).
 *
 * L'archivage (`deleteTenant`) pose `deletedAt`, `deletedBy`, `archivedReason`,
 * `isActive = false` et coupe l'accès au portail (`TenantPortalAccess.isActive = false`).
 * La restauration remet la fiche en service (`deletedAt`, `deletedBy`,
 * `archivedReason` nuls, `isActive = true`) mais NE rouvre PAS le portail :
 * l'accès se rétablit par « Inviter au portail » (nouveau code d'activation au
 * courriel à jour), pour ne pas rouvrir un compte coupé avec d'anciens
 * identifiants à une personne dont la situation a pu changer.
 *
 * Jamais de restauration d'un locataire anonymisé (RGPD) ou visé par une
 * demande d'effacement non refusée (rapprochée par le courriel principal ET le
 * courriel de facturation ; une demande faite depuis une autre adresse n'est
 * pas reconnue).
 *
 * Un locataire actif au même courriel ne bloque pas la restauration (doublons
 * légitimes) : l'action renvoie un avertissement affiché à l'écran.
 */

const RGPD_REFUSAL =
  "Ce locataire a été anonymisé au titre du RGPD : il ne peut pas être restauré.";
const RGPD_REQUEST_REFUSAL =
  "Une demande d'effacement RGPD vise ce locataire : il ne peut pas être restauré. Traitez ou refusez d'abord la demande depuis la page RGPD.";

const DUPLICATE_EMAIL_WARNING =
  "Un locataire actif a déjà ce courriel : vérifiez qu'il ne s'agit pas d'un doublon.";

/** Statuts d'une demande d'effacement qui interdisent la restauration (tous sauf « refusée »). */
const BLOCKING_GDPR_STATUSES = ["pending", "processing", "interrupted", "files_pending", "completed"];

type LockedTenant = {
  id: string;
  email: string | null;
  billingEmail: string | null;
  displayName: string | null;
  deletedAt: Date | null;
};

function isAnonymizedTenant(tenant: { email: string | null; displayName: string | null }): boolean {
  return isAnonymizedEmail(tenant.email) || tenant.displayName === ANONYMIZED_LABEL;
}

export async function restoreTenant(
  societyId: string,
  tenantId: string
): Promise<ActionResult<{ tenantId: string; warning?: string }>> {
  try {
    // Même niveau que l'archivage (`deleteTenant`).
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "locataires", permission: "write" });

    const outcome = await prisma.$transaction(async (tx) => {
      // Verrou de la ligne, filtré par société (anti-IDOR) : une seconde
      // restauration attend la fin de la transaction, comme l'anonymisation
      // (`anonymizeTenant` prend `FOR NO KEY UPDATE` sur la même ligne avant
      // d'écrire ; la purge de conservation saute alors une fiche restaurée).
      const rows = await tx.$queryRaw<LockedTenant[]>`
        SELECT "id", "email", "billingEmail", "displayName", "deletedAt" FROM "Tenant"
        WHERE "id" = ${tenantId} AND "societyId" = ${societyId}
        FOR UPDATE`;
      const tenant = rows?.[0];
      if (!tenant) return { error: "Locataire introuvable" } as const;
      if (!tenant.deletedAt) return { error: "Ce locataire n'est pas archivé." } as const;
      if (isAnonymizedTenant(tenant)) return { error: RGPD_REFUSAL } as const;

      // Demande d'effacement rapprochée par le courriel principal et le
      // courriel de facturation (casse et espaces de bord ignorés).
      const tenantEmails = [...new Set(
        [tenant.email, tenant.billingEmail]
          .map((email) => email?.trim().toLowerCase())
          .filter((email): email is string => !!email)
      )];
      if (tenantEmails.length > 0) {
        const erasure = await tx.gdprRequest.findFirst({
          where: {
            societyId,
            requestType: "deletion",
            status: { in: BLOCKING_GDPR_STATUSES },
            OR: tenantEmails.map((email) => ({
              requesterEmail: { equals: escapeLikeWildcards(email), mode: "insensitive" as const },
            })),
          },
          select: { id: true },
        });
        if (erasure) return { error: RGPD_REQUEST_REFUSAL } as const;
      }

      // Mise à jour conditionnelle : toujours archivé et non anonymisé.
      const restored = await tx.tenant.updateMany({
        where: { id: tenantId, societyId, deletedAt: { not: null }, ...NOT_ANONYMIZED_TENANT_FILTER },
        data: { deletedAt: null, deletedBy: null, archivedReason: null, isActive: true },
      });
      if (restored.count !== 1) return { error: "Ce locataire n'est plus archivé ou ne peut pas être restauré." } as const;

      // Avertissement non bloquant : un autre locataire actif a le même courriel.
      const sameEmail = tenant.email
        ? await tx.tenant.count({
            where: {
              societyId,
              id: { not: tenantId },
              deletedAt: null,
              email: { equals: escapeLikeWildcards(tenant.email.trim()), mode: "insensitive" },
            },
          })
        : 0;

      return { archivedAt: tenant.deletedAt, duplicateEmail: sameEmail > 0 } as const;
    });

    if ("error" in outcome) return { success: false, error: outcome.error };

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Tenant",
      entityId: tenantId,
      details: { action: "RESTORE_TENANT", archivedAt: outcome.archivedAt.toISOString(), portalAccessRestored: false },
    });

    revalidatePath("/locataires");
    revalidatePath(`/locataires/${tenantId}`);
    revalidatePath("/candidatures");
    revalidateSocietyAnalytics(societyId);
    return {
      success: true,
      data: outcome.duplicateEmail ? { tenantId, warning: DUPLICATE_EMAIL_WARNING } : { tenantId },
    };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[restoreTenant]", error);
    return { success: false, error: "Erreur lors de la restauration du locataire" };
  }
}

/** Fiche minimale d'un locataire archivé de la société (page du locataire archivé). */
export async function getArchivedTenant(societyId: string, tenantId: string) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "locataires", permission: "read" });
  if (!context) return null;

  const tenant = await prisma.tenant.findFirst({
    where: { id: tenantId, societyId, deletedAt: { not: null } },
    select: {
      id: true,
      entityType: true,
      companyName: true,
      firstName: true,
      lastName: true,
      displayName: true,
      email: true,
      deletedAt: true,
      archivedReason: true,
    },
  });
  if (!tenant) return null;
  return { ...tenant, anonymized: isAnonymizedTenant(tenant) };
}
