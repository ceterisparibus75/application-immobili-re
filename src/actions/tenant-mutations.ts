"use server";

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
import { activeTenantIds, lockTenants, TENANT_LOCK_TX_OPTIONS } from "@/lib/tenant-locks";
import {
  contactDataFromTenant,
  tenantSyncedFieldChanges,
  type ContactFieldChange,
} from "@/lib/tenant-contact-sync";

export async function createTenant(
  societyId: string,
  input: CreateTenantInput
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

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
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

    const parsed = updateTenantSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }

    const { id, birthDate, ...data } = parsed.data;

    const existing = await prisma.tenant.findFirst({
      where: { id, societyId, deletedAt: null },
    });
    if (!existing) {
      return { success: false, error: "Locataire introuvable" };
    }

    const updateData: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(data)) {
      updateData[key] = value === "" ? null : value;
    }
    if (birthDate !== undefined) {
      updateData.birthDate = birthDate ? new Date(birthDate) : null;
    }

    await prisma.tenant.update({ where: { id }, data: updateData });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Tenant",
      entityId: id,
      details: { updatedFields: Object.keys(data) },
    });

    // Synchroniser la fiche contact si elle existe
    const updated = await prisma.tenant.findUnique({ where: { id } });
    if (updated) {
      await prisma.contact.updateMany({
        where: { tenantId: id },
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
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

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
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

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
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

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
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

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
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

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
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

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

export type SyncTenantsToContactsResult = {
  created: number;
  updated: number;
  /** Fiches de locataires archivés retirées de l'annuaire actif (A589). */
  deactivated: number;
  /**
   * Valeurs de fiches liées qui seraient remplacées par celles du locataire
   * (A590). Non vide = rien n'a été écrit : relancer avec
   * `confirmOverwrites: true` après confirmation de l'utilisateur.
   */
  pendingOverwrites: PendingContactOverwrite[];
  /**
   * Fiches de locataires archivés qui seraient retirées de l'annuaire actif
   * (revue R17, M6). Non nul sans confirmation = rien n'a été écrit.
   */
  pendingDeactivations: number;
};

/**
 * Recopie les locataires actifs dans l'annuaire : crée les fiches manquantes,
 * met à jour les fiches liées dont une valeur diffère, et retire de
 * l'annuaire actif les fiches restées actives de locataires archivés
 * (fusions et archivages antérieurs, A589). Une fiche liée dont un champ repris
 * du locataire diffère (courriel retiré à la main avant le correctif A590,
 * par exemple) n'est remplacée qu'après confirmation : sans
 * `confirmOverwrites`, l'action n'écrit rien et liste ces remplacements ainsi
 * que le nombre de fiches qui seraient retirées de l'annuaire (« tout ou
 * rien », choix soumis à l'utilisateur).
 */
export async function syncTenantsToContacts(
  societyId: string,
  options: { confirmOverwrites?: boolean } = {}
): Promise<ActionResult<SyncTenantsToContactsResult>> {
  try {
    await requireSocietyActionContext(societyId, "GESTIONNAIRE");

    const tenants = await prisma.tenant.findMany({
      where: { societyId, deletedAt: null },
      include: { contact: true },
    });

    const toCreate: Array<{ tenantId: string; data: ReturnType<typeof contactDataFromTenant> & { isActive: boolean } }> = [];
    const toUpdate: Array<{ contactId: string; data: ReturnType<typeof contactDataFromTenant> & { isActive: boolean } }> = [];
    const pendingOverwrites: PendingContactOverwrite[] = [];

    for (const tenant of tenants) {
      const data = { ...contactDataFromTenant(tenant), isActive: tenant.isActive };
      if (!tenant.contact) {
        toCreate.push({ tenantId: tenant.id, data });
        continue;
      }
      const changes = tenantSyncedFieldChanges(tenant.contact, data);
      const activeChanged = tenant.contact.isActive !== tenant.isActive;
      if (changes.length === 0 && !activeChanged) continue;
      toUpdate.push({ contactId: tenant.contact.id, data });
      if (changes.length > 0) {
        pendingOverwrites.push({ contactId: tenant.contact.id, name: tenant.contact.name, fields: changes });
      }
    }

    // Fiches de locataires archivés restées actives : conservées (historique)
    // mais retirées de l'annuaire actif — annoncées avant tout retrait.
    const archived = await prisma.tenant.findMany({
      where: { societyId, deletedAt: { not: null } },
      select: { id: true },
    });
    const archivedIds = (archived ?? []).map((t) => t.id);
    const staleWhere = { tenantId: { in: archivedIds }, isActive: true };
    const pendingDeactivations = archivedIds.length === 0 ? 0 : await prisma.contact.count({ where: staleWhere });

    if ((pendingOverwrites.length > 0 || pendingDeactivations > 0) && !options.confirmOverwrites) {
      return {
        success: true,
        data: { created: 0, updated: 0, deactivated: 0, pendingOverwrites, pendingDeactivations },
      };
    }

    for (const item of toCreate) {
      await prisma.contact.create({
        data: { societyId, tenantId: item.tenantId, ...item.data },
      });
    }
    for (const item of toUpdate) {
      await prisma.contact.update({
        where: { id: item.contactId },
        data: item.data,
      });
    }

    const deactivated = pendingDeactivations === 0
      ? 0
      : (await prisma.contact.updateMany({ where: staleWhere, data: { isActive: false } })).count;

    revalidatePath("/contacts");
    revalidatePath("/locataires");
    revalidateSocietyAnalytics(societyId);

    return {
      success: true,
      data: { created: toCreate.length, updated: toUpdate.length, deactivated, pendingOverwrites: [], pendingDeactivations: 0 },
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
    const context = await requireSocietyActionContext(societyId, "COMPTABLE");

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
    await requireSocietyActionContext(societyId, "COMPTABLE");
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
    const context = await requireSocietyActionContext(societyId, "COMPTABLE");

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
    const context = await requireSocietyActionContext(societyId, "COMPTABLE");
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
