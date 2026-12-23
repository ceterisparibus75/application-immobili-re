"use server";
import { verifyUserPassword } from "@/lib/bank-change";

import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/permissions";
import { checkSubscriptionActive } from "@/lib/plan-limits";
import { createAuditLog } from "@/lib/audit";
import { revalidatePath } from "next/cache";
import { hash } from "bcryptjs";
import { randomInt } from "crypto";
import { sendPortalActivationEmail } from "@/lib/email";
import { env } from "@/lib/env";
import {
  createTenantSchema,
  updateTenantSchema,
  type CreateTenantInput,
  type UpdateTenantInput,
} from "@/validations/tenant";
import type { ActionResult } from "@/actions/society";
import {
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import {
  tenantContactSchema,
  tenantBalanceAdjustmentSchema,
  tenantLedgerImportSchema,
  tenantLedgerImportCancelSchema,
  formatLedgerImportIssues,
  type TenantContactInput,
} from "@/actions/tenant-shared";
import {
  analyzeTenantLedgerImport,
  toLedgerLine,
  type TenantLedgerImportAnalysis,
} from "@/lib/tenant-ledger-import-server";
import { openingBalanceLabel } from "@/lib/tenant-ledger-import";
import { formatAccountingDate } from "@/lib/accounting-dates";
import { toCents } from "@/lib/money-cents";
import { consumeEmailQuota } from "@/lib/email-quota";
import { revalidateSocietyAnalytics } from "@/lib/revalidate-analytics";
import { emitWebhookEvent } from "@/lib/webhooks/delivery";
import { serializeTenant } from "@/lib/public-api/serializers";
import { activeTenantIds, lockContactsOfTenants, lockTenants, TENANT_LOCK_TX_OPTIONS } from "@/lib/tenant-locks";
import {
  contactDataFromTenant,
  sameAnnouncedChanges,
  syncTenantsConfirmationSchema,
  tenantSyncedFieldChanges,
  type AnnouncedContactOverwrite,
  type ContactFieldChange,
  type SyncTenantsConfirmation,
  type TenantSyncedContactData,
  type TenantSyncedContactField,
} from "@/lib/tenant-contact-sync";

export async function createTenant(
  societyId: string,
  input: CreateTenantInput
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "locataires", permission: "write" });

    const subCheck = await checkSubscriptionActive(societyId);
    if (!subCheck.active) return { success: false, error: subCheck.message };

    const parsed = createTenantSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }

    const data = parsed.data;

    const tenant = await prisma.tenant.create({
      data: {
        societyId,
        entityType: data.entityType,
        email: data.email,
        billingEmail: data.billingEmail ?? null,
        phone: data.phone ?? null,
        mobile: data.mobile ?? null,
        riskIndicator: data.riskIndicator,
        notes: data.notes ?? null,
        defaultInvoiceNote: data.defaultInvoiceNote ?? null,
        displayName: data.displayName?.trim() || null,
        ...(data.entityType === "PERSONNE_MORALE"
          ? {
              companyName: data.companyName,
              companyLegalForm: data.companyLegalForm ?? null,
              siret: data.siret ?? null,
              siren: data.siren ?? null,
              codeAPE: data.codeAPE ?? null,
              vatNumber: data.vatNumber ?? null,
              companyAddress: data.companyAddress ?? null,
              shareCapital: data.shareCapital ?? null,
              legalRepName: data.legalRepName ?? null,
              legalRepTitle: data.legalRepTitle ?? null,
              legalRepEmail: data.legalRepEmail ?? null,
              legalRepPhone: data.legalRepPhone ?? null,
            }
          : {
              lastName: data.lastName,
              firstName: data.firstName,
              birthDate: data.birthDate ? new Date(data.birthDate) : null,
              birthPlace: data.birthPlace ?? null,
              personalAddress: data.personalAddress ?? null,
              autoEntrepreneurSiret: data.autoEntrepreneurSiret ?? null,
            }),
      },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "Tenant",
      entityId: tenant.id,
      details: {
        entityType: tenant.entityType,
        name:
          tenant.entityType === "PERSONNE_MORALE"
            ? tenant.companyName
            : `${tenant.firstName} ${tenant.lastName}`,
      },
    });

    // Créer automatiquement la fiche contact
    await prisma.contact.create({
      data: {
        societyId,
        tenantId: tenant.id,
        ...contactDataFromTenant(tenant),
      },
    });

    revalidatePath("/locataires");
    revalidatePath("/contacts");
    revalidateSocietyAnalytics(societyId);

    // Créer l'accès portail et envoyer l'invitation
    const activationCode = String(randomInt(100000, 999999));
    const hashedCode = await hash(activationCode, 10);
    const token = crypto.randomUUID();

    await prisma.tenantPortalAccess.create({
      data: {
        tenantId: tenant.id,
        token,
        isActive: false,
        activationCode: hashedCode,
        activationCodeExpiresAt: new Date(Date.now() + 48 * 60 * 60 * 1000),
      },
    });

    const tenantName =
      tenant.entityType === "PERSONNE_MORALE"
        ? (tenant.companyName ?? "")
        : `${tenant.firstName ?? ""} ${tenant.lastName ?? ""}`.trim();

    // Plafond quotidien atteint : le locataire est créé, l'invitation pourra être renvoyée.
    if (!(await consumeEmailQuota(societyId))) {
      await sendPortalActivationEmail({
        to: tenant.email,
        tenantName,
        activationCode,
        portalUrl: env.AUTH_URL,
      }).catch((err) => console.error("[createTenant] portal email error", err));
    }

    // Webhook « tenant.created » (API publique, offre Enterprise) : jamais bloquant.
    await emitWebhookEvent(societyId, "tenant.created", () => serializeTenant(tenant));

    return { success: true, data: { id: tenant.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) {
      return { success: false, error: error.message };
    }
    if (error instanceof ForbiddenError) {
      return { success: false, error: error.message };
    }
    console.error("[createTenant]", error);
    return { success: false, error: "Erreur lors de la création du locataire" };
  }
}

export async function updateTenant(
  societyId: string,
  input: UpdateTenantInput
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, {
      minRole: "GESTIONNAIRE", module: "locataires", permission: "write",
    });

    const parsed = updateTenantSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }

    const { id, birthDate, currentPassword, ...data } = parsed.data;

    const existing = await prisma.tenant.findFirst({
      where: { id, societyId, deletedAt: null },
    });
    if (!existing) {
      return { success: false, error: "Locataire introuvable" };
    }

    if (data.displayName !== undefined) {
      if ((data.displayName || null) === (existing.displayName || null)) delete data.displayName;
      else {
        const error = await verifyUserPassword(context.userId, currentPassword);
        if (error) return { success: false, error };
      }
    }
    const updateData: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(data)) {
      updateData[key] = value === "" ? null : value;
    }
    if (birthDate !== undefined) {
      updateData.birthDate = birthDate ? new Date(birthDate) : null;
    }

    await prisma.tenant.update({ where: { id, societyId, deletedAt: null }, data: updateData });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Tenant",
      entityId: id,
      details: { updatedFields: Object.keys(data) },
    });

    // Synchroniser la fiche contact si elle existe
    const updated = await prisma.tenant.findUnique({ where: { id, societyId, deletedAt: null } });
    if (updated) {
      await prisma.contact.updateMany({
        where: { tenantId: id, societyId },
        data: contactDataFromTenant(updated),
      });
      // Webhook « tenant.updated » (API publique, offre Enterprise) : jamais bloquant.
      await emitWebhookEvent(societyId, "tenant.updated", () => serializeTenant(updated));
    }

    revalidatePath("/locataires");
    revalidatePath(`/locataires/${id}`);
    revalidatePath("/contacts");
    revalidateSocietyAnalytics(societyId);

    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) {
      return { success: false, error: error.message };
    }
    if (error instanceof ForbiddenError) {
      return { success: false, error: error.message };
    }
    console.error("[updateTenant]", error);
    return { success: false, error: "Erreur lors de la mise à jour" };
  }
}

const TENANT_GONE_MESSAGE =
  "Ce locataire a été archivé ou fusionné avec une autre fiche entre-temps : rien n'a été modifié. Rechargez la page.";

export async function deactivateTenant(
  societyId: string,
  tenantId: string
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "locataires", permission: "write" });

    const activeLeases = await prisma.lease.count({
      where: { societyId, tenantId, status: "EN_COURS", deletedAt: null },
    });
    if (activeLeases > 0) {
      return {
        success: false,
        error: `Impossible : ${activeLeases} bail(aux) actif(s) pour ce locataire`,
      };
    }

    // Concurrence avec une fusion (revue R17, M2) : le locataire est
    // verrouillé en premier (même verrou et même ordre que `mergeTenants` :
    // locataire, puis fiche d'annuaire), puis relu avec ses baux en cours.
    // Une fusion qui vient de lui transférer un bail en cours fait refuser.
    const refusal = await prisma.$transaction(async (tx) => {
      await lockTenants(tx, [tenantId]);
      const active = await activeTenantIds(tx, societyId, [tenantId]);
      if (!active.has(tenantId)) return TENANT_GONE_MESSAGE;
      const leasesNow = await tx.lease.count({
        where: { societyId, tenantId, status: "EN_COURS", deletedAt: null },
      });
      if (leasesNow > 0) {
        return `Impossible : ${leasesNow} bail(aux) actif(s) pour ce locataire (rattaché(s) entre-temps, par exemple par une fusion). Rechargez la page.`;
      }
      await tx.tenant.update({ where: { id: tenantId }, data: { isActive: false } });
      // Désactiver la fiche contact associée
      await tx.contact.updateMany({ where: { tenantId }, data: { isActive: false } });
      return null;
    }, TENANT_LOCK_TX_OPTIONS);
    if (refusal) return { success: false, error: refusal };

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Tenant",
      entityId: tenantId,
      details: { isActive: false },
    });

    revalidatePath("/locataires");
    revalidatePath("/contacts");
    revalidateSocietyAnalytics(societyId);
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) {
      return { success: false, error: error.message };
    }
    if (error instanceof ForbiddenError) {
      return { success: false, error: error.message };
    }
    console.error("[deactivateTenant]", error);
    return { success: false, error: "Erreur lors de la désactivation" };
  }
}

export async function createTenantContact(
  societyId: string,
  tenantId: string,
  input: TenantContactInput
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "locataires", permission: "write" });

    const parsed = tenantContactSchema.safeParse(input);
    if (!parsed.success) {
      return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };
    }

    const tenant = await prisma.tenant.findFirst({ where: { id: tenantId, societyId, deletedAt: null } });
    if (!tenant) return { success: false, error: "Locataire introuvable" };

    const contact = await prisma.tenantContact.create({
      data: { tenantId, ...parsed.data },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "TenantContact",
      entityId: contact.id,
      details: { tenantId, name: contact.name },
    });

    revalidatePath(`/locataires/${tenantId}`);
    return { success: true, data: { id: contact.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[createTenantContact]", error);
    return { success: false, error: "Erreur lors de la création du contact" };
  }
}

export async function updateTenantContact(
  societyId: string,
  contactId: string,
  input: TenantContactInput
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "locataires", permission: "write" });

    const parsed = tenantContactSchema.safeParse(input);
    if (!parsed.success) {
      return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };
    }

    const existing = await prisma.tenantContact.findFirst({
      where: { id: contactId, tenant: { societyId } },
    });
    if (!existing) return { success: false, error: "Contact introuvable" };

    await prisma.tenantContact.update({ where: { id: contactId }, data: parsed.data });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "TenantContact",
      entityId: contactId,
      details: { updatedFields: Object.keys(parsed.data) },
    });

    revalidatePath(`/locataires/${existing.tenantId}`);
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[updateTenantContact]", error);
    return { success: false, error: "Erreur lors de la mise à jour du contact" };
  }
}

export async function deleteTenant(
  societyId: string,
  tenantId: string
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "locataires", permission: "delete" });

    const tenant = await prisma.tenant.findFirst({
      where: { id: tenantId, societyId, deletedAt: null },
      include: { leases: { where: { status: "EN_COURS", deletedAt: null } } },
    });
    if (!tenant) return { success: false, error: "Locataire introuvable" };

    if (tenant.leases.length > 0) {
      return { success: false, error: "Impossible de supprimer un locataire ayant un bail actif. Résiliez d'abord ses baux." };
    }

    // Concurrence avec une fusion (revue R17, I1-I2) : le locataire est
    // verrouillé EN PREMIER (même verrou et même ordre que `mergeTenants` :
    // locataire, accès portail, fiche d'annuaire, locataire), puis relu sous
    // verrou avec ses baux en cours. Une fusion validée entre-temps (fiche
    // archivée, ou bail en cours reçu de la source) fait refuser ; l'ordre
    // unique « locataire d'abord » exclut l'interblocage.
    const refusal = await prisma.$transaction(async (tx) => {
      await lockTenants(tx, [tenantId]);
      const active = await activeTenantIds(tx, societyId, [tenantId]);
      if (!active.has(tenantId)) return TENANT_GONE_MESSAGE;
      const leasesNow = await tx.lease.count({
        where: { tenantId, status: "EN_COURS", deletedAt: null },
      });
      if (leasesNow > 0) {
        return "Impossible de supprimer un locataire ayant un bail actif : un bail lui a été rattaché entre-temps (par exemple par une fusion). Rechargez la page.";
      }

      // Les factures comptables restent conservées ; l'action archive le locataire.
      const accountingInvoices = await tx.invoice.count({
        where: { tenantId, status: { not: "BROUILLON" } },
      });

      await tx.tenantPortalAccess.updateMany({ where: { tenantId }, data: { isActive: false } });
      // Fiche d'annuaire conservée (historique) mais retirée de l'annuaire actif (A589).
      await tx.contact.updateMany({ where: { tenantId, isActive: true }, data: { isActive: false } });
      await tx.tenant.update({
        where: { id: tenantId },
        data: {
          isActive: false,
          deletedAt: new Date(),
          deletedBy: context.userId,
          archivedReason: accountingInvoices > 0
            ? `Archivage avec ${accountingInvoices} facture(s) comptable(s) conservée(s)`
            : "Suppression utilisateur",
        },
      });
      return null;
    }, TENANT_LOCK_TX_OPTIONS);
    if (refusal) return { success: false, error: refusal };

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "DELETE",
      entity: "Tenant",
      entityId: tenantId,
      details: {
        name: tenant.companyName ?? `${tenant.firstName} ${tenant.lastName}`,
      },
    });

    revalidatePath("/locataires");
    revalidateSocietyAnalytics(societyId);
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[deleteTenant]", error);
    return { success: false, error: "Erreur lors de la suppression du locataire" };
  }
}

export async function deleteTenantContact(
  societyId: string,
  contactId: string
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "locataires", permission: "delete" });

    const existing = await prisma.tenantContact.findFirst({
      where: { id: contactId, tenant: { societyId } },
    });
    if (!existing) return { success: false, error: "Contact introuvable" };

    await prisma.tenantContact.delete({ where: { id: contactId } });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "DELETE",
      entity: "TenantContact",
      entityId: contactId,
      details: { tenantId: existing.tenantId },
    });

    revalidatePath(`/locataires/${existing.tenantId}`);
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[deleteTenantContact]", error);
    return { success: false, error: "Erreur lors de la suppression du contact" };
  }
}

export async function inviteOrReinviteTenant(
  societyId: string,
  tenantId: string
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "locataires", permission: "write" });

    const tenant = await prisma.tenant.findFirst({
      where: { id: tenantId, societyId, deletedAt: null },
    });
    if (!tenant) return { success: false, error: "Locataire introuvable" };

    const activationCode = String(randomInt(100000, 999999));
    const hashedCode = await hash(activationCode, 10);
    const token = crypto.randomUUID();

    await prisma.tenantPortalAccess.upsert({
      where: { tenantId },
      create: {
        tenantId,
        token,
        isActive: false,
        activationCode: hashedCode,
        activationCodeExpiresAt: new Date(Date.now() + 48 * 60 * 60 * 1000),
      },
      update: {
        activationCode: hashedCode,
        activationCodeExpiresAt: new Date(Date.now() + 48 * 60 * 60 * 1000),
        invitedAt: new Date(),
      },
    });

    const tenantName =
      tenant.entityType === "PERSONNE_MORALE"
        ? (tenant.companyName ?? "")
        : `${tenant.firstName ?? ""} ${tenant.lastName ?? ""}`.trim();

    const emailQuotaError = await consumeEmailQuota(societyId);
    if (emailQuotaError) return { success: false, error: emailQuotaError };
    await sendPortalActivationEmail({
      to: tenant.email,
      tenantName,
      activationCode,
      portalUrl: env.AUTH_URL,
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "SEND_EMAIL",
      entity: "Tenant",
      entityId: tenantId,
      details: { action: "portal_invitation" },
    });

    revalidatePath(`/locataires/${tenantId}`);
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[inviteOrReinviteTenant]", error);
    return { success: false, error: "Erreur lors de l'envoi de l'invitation" };
  }
}

// ============================================================
// Synchroniser les locataires vers l'annuaire (Contacts)
// ============================================================

export type PendingContactOverwrite = {
  contactId: string;
  name: string;
  fields: ContactFieldChange[];
};

export type PendingContactDeactivation = {
  contactId: string;
  name: string;
};

export type SyncTenantsToContactsResult = {
  created: number;
  /** Fiches qui seront créées, annoncées à la première étape (créées dans tous les cas après la réponse). */
  pendingCreations: number;
  /** Fiches liées écrites (remplacements cochés et fiches réactivées ou désactivées avec leur locataire). */
  updated: number;
  /** Fiches cochées dont les valeurs ont été remplacées par celles du locataire. */
  replaced: number;
  /**
   * Fiches gardées telles quelles : toutes celles de `confirmation.keep` encore
   * divergentes (le client y renvoie à chaque réponse les fiches gardées aux
   * annonces précédentes : total, pas un incrément).
   */
  kept: number;
  /**
   * Fiches cochées non modifiées parce qu'elles ne sont plus liées à un
   * locataire actif de la société (locataire fusionné ou archivé entre
   * l'annonce et la réponse) — signalées dans le bilan.
   */
  noLongerLinked: PendingContactDeactivation[];
  /** Fiches de locataires archivés retirées de l'annuaire actif (A589). */
  deactivated: number;
  /**
   * Fiches liées dont des valeurs diffèrent de celles du locataire, à annoncer
   * (D2) : à la première étape, toutes ; après une réponse, celles dont les
   * valeurs ont changé depuis l'annonce ou apparues depuis (D3), non remplacées.
   */
  pendingOverwrites: PendingContactOverwrite[];
  /** Fiches de locataires archivés à retirer de l'annuaire, à annoncer (revue R17, M6). */
  pendingDeactivations: PendingContactDeactivation[];
  /** Vrai après une réponse si des fiches ont changé depuis l'annonce : l'application redemande. */
  changedSinceAnnouncement: boolean;
};

/** Violation d'unicité Prisma (P2002). */
function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "P2002";
}

type SyncedContactRow = Record<TenantSyncedContactField, string | null> & { id: string; isActive: boolean };

/**
 * Remplace une fiche cochée (D3) : le locataire puis sa fiche sont verrouillés
 * et relus ; les valeurs ne sont écrites que si elles sont toujours celles
 * annoncées. Renvoie les valeurs actuelles sinon (à réannoncer), ou null si la
 * fiche n'est plus celle d'un locataire actif de la société.
 */
async function replaceAnnouncedContact(
  societyId: string,
  tenantId: string,
  announced: AnnouncedContactOverwrite,
): Promise<{ status: "remplacee" } | { status: "changee"; pending: PendingContactOverwrite } | { status: "absente" }> {
  return prisma.$transaction(async (tx) => {
    await lockTenants(tx, [tenantId]);
    await lockContactsOfTenants(tx, [tenantId]);
    const tenant = await tx.tenant.findFirst({ where: { id: tenantId, societyId, deletedAt: null } });
    const contact = await tx.contact.findUnique({ where: { id: announced.contactId } });
    if (!tenant || !contact || contact.tenantId !== tenantId) return { status: "absente" as const };
    const next = contactDataFromTenant(tenant);
    const changes = tenantSyncedFieldChanges(contact, next);
    if (!sameAnnouncedChanges(changes, announced.fields)) {
      return {
        status: "changee" as const,
        pending: { contactId: contact.id, name: contact.name, fields: changes },
      };
    }
    const data: Partial<TenantSyncedContactData> & { isActive: boolean } = { isActive: tenant.isActive };
    for (const change of changes) (data as Record<string, unknown>)[change.field] = next[change.field];
    await tx.contact.update({ where: { id: contact.id }, data });
    return { status: "remplacee" as const };
  }, TENANT_LOCK_TX_OPTIONS);
}

/**
 * Recopie les locataires actifs dans l'annuaire : crée les fiches manquantes,
 * aligne les fiches liées et retire de l'annuaire actif les fiches restées
 * actives de locataires archivés (fusions et archivages antérieurs, A589).
 *
 * Deux étapes (décisions D2 et D3 de l'utilisateur, 17/12/2026) :
 * 1. Sans `confirmation` : si une fiche liée a une valeur différente de celle
 *    du locataire (courriel retiré à la main avant le correctif A590, par
 *    exemple) ou si des fiches seraient retirées, rien n'est écrit et chaque
 *    fiche est annoncée (valeurs actuelles, puis nouvelles). Sinon, les
 *    créations et alignements se font tout de suite.
 * 2. Avec `confirmation` (réponse de l'utilisateur) : les créations et les
 *    retraits annoncés se font dans tous les cas ; seules les fiches cochées
 *    sont remplacées, et seulement si leurs valeurs sont exactement celles
 *    annoncées (le serveur compare à ce que le client renvoie). Une fiche dont
 *    une valeur a changé depuis l'annonce, une divergence ou un retrait apparus
 *    depuis sont réannoncés sans être appliqués (`changedSinceAnnouncement`).
 */
export async function syncTenantsToContacts(
  societyId: string,
  options: { confirmation?: SyncTenantsConfirmation } = {}
): Promise<ActionResult<SyncTenantsToContactsResult>> {
  try {
    await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "locataires", permission: "write" });

    let confirmation: SyncTenantsConfirmation | null = null;
    if (options.confirmation !== undefined) {
      const parsed = syncTenantsConfirmationSchema.safeParse(options.confirmation);
      if (!parsed.success) return { success: false, error: "Réponse de synchronisation invalide : relancez la synchronisation." };
      confirmation = parsed.data;
    }

    const tenants = await prisma.tenant.findMany({
      where: { societyId, deletedAt: null },
      include: { contact: true },
    });

    const toCreate: Array<{ tenantId: string; data: TenantSyncedContactData & { isActive: boolean } }> = [];
    // Fiches sans divergence de valeur dont seul l'état actif suit le locataire.
    const toAlign: Array<{ contactId: string; isActive: boolean }> = [];
    const divergent: Array<{ tenantId: string; contact: SyncedContactRow & { name: string }; changes: ContactFieldChange[]; isActive: boolean }> = [];

    for (const tenant of tenants) {
      const data = { ...contactDataFromTenant(tenant), isActive: tenant.isActive };
      if (!tenant.contact) {
        toCreate.push({ tenantId: tenant.id, data });
        continue;
      }
      const changes = tenantSyncedFieldChanges(tenant.contact, data);
      const activeChanged = tenant.contact.isActive !== tenant.isActive;
      if (changes.length > 0) {
        divergent.push({ tenantId: tenant.id, contact: tenant.contact, changes, isActive: tenant.isActive });
      } else if (activeChanged) {
        toAlign.push({ contactId: tenant.contact.id, isActive: tenant.isActive });
      }
    }

    // Fiches de locataires archivés restées actives : conservées (historique)
    // mais retirées de l'annuaire actif — annoncées avant tout retrait.
    const archived = await prisma.tenant.findMany({
      where: { societyId, deletedAt: { not: null } },
      select: { id: true },
    });
    const archivedIds = (archived ?? []).map((t) => t.id);
    const stale = archivedIds.length === 0
      ? []
      : ((await prisma.contact.findMany({
          where: { tenantId: { in: archivedIds }, isActive: true },
          select: { id: true, name: true },
        })) ?? []);
    const staleAnnouncements: PendingContactDeactivation[] = stale.map((c) => ({ contactId: c.id, name: c.name }));
    const announcementOf = (d: (typeof divergent)[number]): PendingContactOverwrite => ({
      contactId: d.contact.id,
      name: d.contact.name,
      fields: d.changes,
    });

    // Étape 1 : annonce, rien n'est écrit tant qu'il y a quelque chose à confirmer.
    if (!confirmation && (divergent.length > 0 || stale.length > 0)) {
      return {
        success: true,
        data: {
          created: 0, pendingCreations: toCreate.length, updated: 0, replaced: 0, kept: 0, noLongerLinked: [], deactivated: 0,
          pendingOverwrites: divergent.map(announcementOf),
          pendingDeactivations: staleAnnouncements,
          changedSinceAnnouncement: false,
        },
      };
    }

    // Créations et alignements de l'état actif : dans tous les cas.
    // Une fusion validée depuis la lecture peut avoir rattaché à ce locataire
    // la fiche du locataire fusionné (unicité de Contact.tenantId) : la
    // création est alors ignorée et la fiche rattachée relue — annoncée si ses
    // valeurs diffèrent de celles du locataire —, au lieu de faire échouer
    // toute la synchronisation (relecture R19).
    let created = 0;
    const linkedMeanwhile: PendingContactOverwrite[] = [];
    // Toutes les fiches relues après l'erreur d'unicité, qu'elles diffèrent ou
    // non du nouveau locataire (relecture R21) ; seules celles qui diffèrent
    // sont annoncées (`linkedMeanwhile`).
    const relinked = new Set<string>();
    for (const item of toCreate) {
      try {
        await prisma.contact.create({
          data: { societyId, tenantId: item.tenantId, ...item.data },
        });
        created++;
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        const linked = await prisma.contact.findUnique({ where: { tenantId: item.tenantId } });
        if (!linked) throw error;
        const changes = tenantSyncedFieldChanges(linked, item.data);
        relinked.add(linked.id);
        if (changes.length > 0) linkedMeanwhile.push({ contactId: linked.id, name: linked.name, fields: changes });
      }
    }
    for (const item of toAlign) {
      await prisma.contact.update({ where: { id: item.contactId }, data: { isActive: item.isActive } });
    }
    let updated = toAlign.length;

    // Fiches divergentes : seules les cochées, et seulement si inchangées.
    const replaceById = new Map((confirmation?.replace ?? []).map((r) => [r.contactId, r]));
    const keepIds = new Set(confirmation?.keep ?? []);
    const reannounce: PendingContactOverwrite[] = [...linkedMeanwhile];
    const noLongerLinked: PendingContactDeactivation[] = [];
    let replaced = 0;
    let kept = 0;
    // Fiches relues après l'erreur d'unicité : la lecture initiale, antérieure
    // à la fusion, les range aussi sous l'ancien locataire (archivé depuis).
    // Écartées de la boucle, sans être comptées (ni remplacées, ni gardées, ni
    // « plus liées ») ; annoncées une seule fois, avec les valeurs du nouveau
    // locataire, et seulement si elles en diffèrent (relectures R20 et R21).
    for (const item of divergent) {
      if (relinked.has(item.contact.id)) continue;
      const announced = replaceById.get(item.contact.id);
      if (announced) {
        const outcome = await replaceAnnouncedContact(societyId, item.tenantId, announced);
        if (outcome.status === "remplacee") {
          replaced++;
          updated++;
        } else if (outcome.status === "changee") {
          reannounce.push(outcome.pending);
        } else {
          // Cas résiduel connu (documenté) : si une fusion S → T rattache
          // cette fiche à T, créé sans fiche APRÈS la lecture, entre la lecture
          // et le verrou, la fiche est dite ici « plus liée à un locataire
          // actif » alors qu'elle l'est à T. Rien n'est écrit. Le cas ordinaire
          // (T sans fiche AU MOMENT de la lecture) : la fiche relue après
          // l'erreur d'unicité est dans `relinked`, écartée ci-dessus, qu'elle
          // diffère de T ou non.
          noLongerLinked.push({ contactId: item.contact.id, name: item.contact.name });
        }
      } else if (keepIds.has(item.contact.id)) {
        // Gardée telle quelle ; seul l'état actif suit le locataire.
        kept++;
        if (item.contact.isActive !== item.isActive) {
          await prisma.contact.update({ where: { id: item.contact.id }, data: { isActive: item.isActive } });
          updated++;
        }
      } else {
        // Divergence apparue depuis l'annonce : annoncée, rien n'est remplacé.
        reannounce.push(announcementOf(item));
      }
    }
    // Fiches cochées dont le locataire a été fusionné ou archivé avant cette
    // lecture : absentes des fiches divergentes, signalées dans le bilan
    // (seulement celles de locataires archivés de la société).
    const seen = new Set(divergent.map((d) => d.contact.id));
    const unseen = [...replaceById.keys()].filter((id) => !seen.has(id));
    if (unseen.length > 0 && archivedIds.length > 0) {
      const gone = (await prisma.contact.findMany({
        where: { id: { in: unseen }, tenantId: { in: archivedIds } },
        select: { id: true, name: true },
      })) ?? [];
      for (const c of gone) noLongerLinked.push({ contactId: c.id, name: c.name });
    }

    // Retraits : seulement ceux annoncés ; ceux apparus depuis sont annoncés.
    const announcedRemovals = new Set(confirmation?.deactivate ?? []);
    const removable = stale.filter((c) => announcedRemovals.has(c.id)).map((c) => c.id);
    const newRemovals = staleAnnouncements.filter((c) => !announcedRemovals.has(c.contactId));
    const deactivated = removable.length === 0
      ? 0
      : (await prisma.contact.updateMany({
          where: { id: { in: removable }, tenantId: { in: archivedIds }, isActive: true },
          data: { isActive: false },
        })).count;

    revalidatePath("/contacts");
    revalidatePath("/locataires");
    revalidateSocietyAnalytics(societyId);

    return {
      success: true,
      data: {
        created,
        pendingCreations: 0,
        updated,
        replaced,
        kept,
        noLongerLinked,
        deactivated,
        // Une fiche n'apparaît qu'une fois dans l'annonce (la première entrée,
        // relue en dernier, est gardée).
        pendingOverwrites: reannounce.filter((o, i) => reannounce.findIndex((x) => x.contactId === o.contactId) === i),
        pendingDeactivations: newRemovals,
        changedSinceAnnouncement: reannounce.length > 0 || newRemovals.length > 0,
      },
    };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[syncTenantsToContacts]", error);
    return { success: false, error: "Erreur lors de la synchronisation" };
  }
}

export async function createTenantBalanceAdjustment(
  societyId: string,
  input: unknown
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "facturation", permission: "write" });

    const subCheck = await checkSubscriptionActive(societyId);
    if (!subCheck.active) return { success: false, error: subCheck.message };

    const parsed = tenantBalanceAdjustmentSchema.safeParse(input);
    if (!parsed.success) {
      return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };
    }

    const tenant = await prisma.tenant.findFirst({
      where: { id: parsed.data.tenantId, societyId, deletedAt: null },
    });
    if (!tenant) return { success: false, error: "Locataire introuvable" };

    // Trouver le bail actif si existant
    const activeLease = await prisma.lease.findFirst({
      where: { societyId, tenantId: parsed.data.tenantId, status: "EN_COURS", deletedAt: null },
      select: { id: true },
    });

    const amount = parsed.data.vatRate === undefined
      ? parsed.data.amount
      : parsed.data.amount * (1 + parsed.data.vatRate / 100);

    const adjustment = await prisma.tenantBalanceAdjustment.create({
      data: {
        societyId,
        tenantId: parsed.data.tenantId,
        leaseId: activeLease?.id ?? null,
        label: parsed.data.label,
        amount: Math.round(amount * 100) / 100,
        dueDate: new Date(parsed.data.dueDate),
        notes: parsed.data.notes || null,
      },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "TenantBalanceAdjustment",
      entityId: adjustment.id,
      details: {
        type: "OPENING_BALANCE_IMPORT",
        tenantId: parsed.data.tenantId,
        label: parsed.data.label,
        amount: adjustment.amount,
      },
    });

    revalidatePath(`/locataires/${parsed.data.tenantId}`);
    revalidatePath("/facturation");
    revalidateSocietyAnalytics(societyId);

    return { success: true, data: { id: adjustment.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[createTenantBalanceAdjustment]", error);
    return { success: false, error: "Erreur lors de l'import du solde précédent" };
  }
}

class LedgerImportRefusedError extends Error {}

async function resolveLedgerImportContext(societyId: string, input: unknown) {
  const parsed = tenantLedgerImportSchema.safeParse(input);
  if (!parsed.success) return { error: formatLedgerImportIssues(parsed.error) } as const;

  const tenant = await prisma.tenant.findFirst({
    where: { id: parsed.data.tenantId, societyId, deletedAt: null },
    select: { id: true },
  });
  if (!tenant) return { error: "Locataire introuvable" } as const;
  return { data: parsed.data, lines: parsed.data.lines.map(toLedgerLine) } as const;
}

function formatExistingBatchMessage(existing: { importedAt: string; lines: number }): string {
  return `Ce relevé a déjà été importé pour ce locataire le ${formatAccountingDate(existing.importedAt)} `
    + `(${existing.lines} ligne(s)). Annulez d'abord ce lot si vous voulez le réimporter.`;
}

/**
 * Aperçu serveur d'un relevé locataire avant import (A200, A201) : lot déjà
 * importé (même empreinte), mouvements en double, écarts entre le solde du
 * fichier et le cumul calculé, solde d'ouverture « Solde repris au … ».
 */
export async function previewTenantLedgerImport(
  societyId: string,
  input: unknown
): Promise<ActionResult<TenantLedgerImportAnalysis>> {
  try {
    await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "facturation", permission: "read" });
    const resolved = await resolveLedgerImportContext(societyId, input);
    if ("error" in resolved) return { success: false, error: resolved.error };
    const analysis = await analyzeTenantLedgerImport(prisma, {
      societyId,
      tenantId: resolved.data.tenantId,
      lines: resolved.lines,
    });
    return { success: true, data: analysis };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[previewTenantLedgerImport]", error);
    return { success: false, error: "Erreur lors de l'analyse du relevé locataire" };
  }
}

/**
 * Importe un relevé locataire historique exporté d'un ancien logiciel.
 * Les lignes restent hors facture et ne génèrent aucun numéro.
 *
 * Contrôles (audit Codex du 16/12/2026) : schéma serveur strict (dates
 * réelles, montants lisibles, A203/A204), lignes ambiguës confirmées (A202),
 * fichier déjà importé refusé et doublons à confirmer (A200, sous verrou
 * consultatif par locataire), solde d'ouverture explicite (A201).
 */
export async function importTenantLedgerStatement(
  societyId: string,
  input: unknown
): Promise<ActionResult<{ imported: number; batchId: string; balanceGaps: number }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "facturation", permission: "write" });

    const subCheck = await checkSubscriptionActive(societyId);
    if (!subCheck.active) return { success: false, error: subCheck.message };

    const resolved = await resolveLedgerImportContext(societyId, input);
    if ("error" in resolved) return { success: false, error: resolved.error };
    const { data, lines } = resolved;

    const ambiguous = data.lines
      .map((line, index) => ({ line, index }))
      .filter(({ line }) => line.debit !== 0 && line.credit !== 0 && !line.confirmAmbiguous);
    if (ambiguous.length > 0) {
      return {
        success: false,
        error: ambiguous.slice(0, 10)
          .map(({ index }) => `Ligne ${index + 1} : un débit et un crédit sont renseignés ; confirmez la ligne avant l'import`)
          .join(" ; "),
      };
    }

    let leaseId = data.leaseId ?? null;
    if (leaseId) {
      const lease = await prisma.lease.findFirst({
        where: { id: leaseId, societyId, tenantId: data.tenantId, deletedAt: null },
        select: { id: true },
      });
      if (!lease) return { success: false, error: "Bail introuvable pour ce locataire" };
    } else {
      const activeLease = await prisma.lease.findFirst({
        where: { societyId, tenantId: data.tenantId, status: "EN_COURS", deletedAt: null },
        select: { id: true },
      });
      leaseId = activeLease?.id ?? null;
    }

    const result = await prisma.$transaction(async (tx) => {
      // Deux imports simultanés du même fichier : le second attend le premier puis voit son lot.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`tenant-ledger-import:${data.tenantId}`}))`;
      const analysis = await analyzeTenantLedgerImport(tx, { societyId, tenantId: data.tenantId, lines });
      if (analysis.existingBatch) {
        throw new LedgerImportRefusedError(formatExistingBatchMessage(analysis.existingBatch));
      }
      if (analysis.duplicates.length > 0 && !data.acceptDuplicates) {
        throw new LedgerImportRefusedError(
          `${analysis.duplicates.length} mouvement(s) en double (même date, même montant, même libellé) : `
          + analysis.duplicates.slice(0, 5).map((d) => `ligne ${d.line}`).join(", ")
          + ". Vérifiez l'aperçu et confirmez l'import des doublons.",
        );
      }

      const rows = data.lines.map((line) => ({
        societyId,
        tenantId: data.tenantId,
        leaseId,
        label: line.label,
        amount: (line.debit - line.credit) / 100,
        dueDate: new Date(line.date),
        notes: null,
        reference: line.reference || null,
        periodLabel: line.periodLabel || null,
        periodStart: line.periodStart ? new Date(line.periodStart) : null,
        periodEnd: line.periodEnd ? new Date(line.periodEnd) : null,
        balanceAfter: line.balanceAfter === null ? null : line.balanceAfter / 100,
        source: "LEDGER_IMPORT",
        importBatchId: analysis.batchId,
      })).filter((row) => row.amount !== 0);

      if (data.includeOpeningBalance && analysis.openingBalance) {
        rows.unshift({
          societyId,
          tenantId: data.tenantId,
          leaseId,
          label: openingBalanceLabel(analysis.openingBalance.date),
          amount: analysis.openingBalance.amount,
          dueDate: new Date(analysis.openingBalance.date),
          notes: null,
          reference: null,
          periodLabel: null,
          periodStart: null,
          periodEnd: null,
          balanceAfter: analysis.openingBalance.amount,
          source: "LEDGER_IMPORT",
          importBatchId: analysis.batchId,
        });
      }
      if (rows.length === 0) throw new LedgerImportRefusedError("Aucune ligne avec débit ou crédit à importer");

      await tx.tenantBalanceAdjustment.createMany({ data: rows });
      return { analysis, imported: rows.length };
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "TenantBalanceAdjustment",
      entityId: result.analysis.batchId,
      details: {
        type: "TENANT_LEDGER_IMPORT",
        tenantId: data.tenantId,
        imported: result.imported,
        batchId: result.analysis.batchId,
        duplicatesAccepted: result.analysis.duplicates.length,
        balanceGaps: result.analysis.balanceGaps.length,
        openingBalance: data.includeOpeningBalance ? result.analysis.openingBalance?.amount ?? null : null,
      },
    });

    revalidatePath(`/locataires/${data.tenantId}`);
    revalidatePath("/facturation");
    revalidateSocietyAnalytics(societyId);

    return {
      success: true,
      data: { imported: result.imported, batchId: result.analysis.batchId, balanceGaps: result.analysis.balanceGaps.length },
    };
  } catch (error) {
    if (error instanceof LedgerImportRefusedError) return { success: false, error: error.message };
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[importTenantLedgerStatement]", error);
    return { success: false, error: "Erreur lors de l'import du relevé locataire" };
  }
}

/**
 * Annule un lot d'import de relevé entier (A200) : supprime toutes ses lignes,
 * y compris « Solde repris au … ». Refusé si une ligne est rapprochée d'un
 * virement (annuler d'abord le rapprochement). Journalisé.
 */
export async function cancelTenantLedgerImport(
  societyId: string,
  input: unknown
): Promise<ActionResult<{ deleted: number }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "facturation", permission: "write" });
    const parsed = tenantLedgerImportCancelSchema.safeParse(input);
    if (!parsed.success) return { success: false, error: "Lot d'import invalide" };
    const { tenantId, batchId } = parsed.data;
    const where = { societyId, tenantId, importBatchId: batchId, source: "LEDGER_IMPORT" };

    const outcome = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`tenant-ledger-import:${tenantId}`}))`;
      const rows = await tx.tenantBalanceAdjustment.findMany({
        where,
        select: { id: true, amount: true, isReconciled: true },
      });
      if (rows.length === 0) throw new LedgerImportRefusedError("Lot d'import introuvable");
      const reconciled = rows.filter((r) => r.isReconciled).length;
      if (reconciled > 0) {
        throw new LedgerImportRefusedError(
          `${reconciled} ligne(s) de ce lot sont rapprochées d'un virement : annulez d'abord le rapprochement.`,
        );
      }
      const deleted = await tx.tenantBalanceAdjustment.deleteMany({ where: { ...where, isReconciled: false } });
      return { deleted: deleted.count, totalCents: rows.reduce((sum, r) => sum + toCents(r.amount), 0) };
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "DELETE",
      entity: "TenantBalanceAdjustment",
      entityId: batchId,
      details: {
        type: "TENANT_LEDGER_IMPORT_CANCEL",
        tenantId,
        batchId,
        deleted: outcome.deleted,
        totalAmount: outcome.totalCents / 100,
      },
    });

    revalidatePath(`/locataires/${tenantId}`);
    revalidatePath("/facturation");
    revalidateSocietyAnalytics(societyId);
    return { success: true, data: { deleted: outcome.deleted } };
  } catch (error) {
    if (error instanceof LedgerImportRefusedError) return { success: false, error: error.message };
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[cancelTenantLedgerImport]", error);
    return { success: false, error: "Erreur lors de l'annulation de l'import" };
  }
}

export async function createManualDebit(
  societyId: string,
  input: unknown
): Promise<ActionResult<{ id: string }>> {
  return createTenantBalanceAdjustment(societyId, input);
}
