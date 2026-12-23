"use server";
import { formatLetterHtml } from "@/lib/letter-html";


import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/permissions";
import { createAuditLog } from "@/lib/audit";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "./society";
import { generateLetterSchema, saveCustomTemplateSchema } from "@/validations/letter-template";
import { BUILTIN_TEMPLATES, interpolateTemplate } from "@/lib/letter-templates";
import { generateLetterPdf } from "@/lib/letter-pdf";
import { getTenantDisplayName } from "@/lib/tenant-format";
import { loadLetterRecipientData } from "@/lib/letter-recipient-data";
import {
  buildRecipientValues,
  missingRecipientFieldsMessage,
  type AutoFillData,
  type LetterVariableLike,
} from "@/lib/letter-recipient-values";
import {
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";

// ── Locataires avec bail actif pour sélection courrier ──────────

interface TenantForLetter {
  id: string;
  name: string;
  firstName: string;
  lastName: string;
  leaseId?: string;
  societyId?: string;
  societyName?: string;
  /** Lot et immeuble du bail (distingue plusieurs baux d'un même locataire). */
  leaseLabel?: string;
}

type LeaseLabelSource = { lot?: { number?: string | null; building?: { name?: string | null } | null } | null };

function leaseLabel(lease: LeaseLabelSource): string | undefined {
  const parts = [lease.lot?.building?.name, lease.lot?.number ? `lot ${lease.lot.number}` : null].filter(Boolean);
  return parts.length > 0 ? parts.join(", ") : undefined;
}

export async function getTenantsWithLease(
  societyId: string
): Promise<ActionResult<TenantForLetter[]>> {
  try {
    await requireSocietyActionContext(societyId, { minRole: "LECTURE", module: "relances", permission: "read" });

    const tenants = await prisma.tenant.findMany({
      where: { societyId, isActive: true, deletedAt: null },
      select: {
        id: true,
        entityType: true,
        companyName: true,
        firstName: true,
        lastName: true,
        leases: {
          where: { status: "EN_COURS", deletedAt: null, isThirdPartyManaged: false },
          select: { id: true },
          take: 1,
          orderBy: { startDate: "desc" },
        },
      },
      orderBy: [{ companyName: "asc" }, { lastName: "asc" }, { firstName: "asc" }],
    });

    return {
      success: true,
      data: tenants.map((t) => ({
        id: t.id,
        name: getTenantDisplayName(t),
        firstName: t.firstName ?? "",
        lastName: t.lastName ?? "",
        leaseId: t.leases[0]?.id,
      })),
    };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifié" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    return { success: false, error: "Erreur lors du chargement des locataires" };
  }
}

// ── Immeubles avec locataires actifs (pour envoi groupé) ──────────

export interface BuildingForLetter {
  id: string;
  name: string;
  city: string;
  /** Une entrée par bail en cours (A188) : la liste affichée est exactement celle de l'envoi. */
  tenants: { id: string; name: string; leaseId: string; leaseLabel?: string }[];
}

export async function getBuildingsWithTenants(
  societyId: string
): Promise<ActionResult<BuildingForLetter[]>> {
  try {
    await requireSocietyActionContext(societyId, { minRole: "LECTURE", module: "relances", permission: "read" });

    const buildings = await prisma.building.findMany({
      where: { societyId },
      select: {
        id: true, name: true, city: true,
        lots: {
          select: {
            number: true,
            leases: {
              where: { status: "EN_COURS", deletedAt: null, isThirdPartyManaged: false },
              select: {
                id: true,
                tenant: { select: { id: true, firstName: true, lastName: true, companyName: true, entityType: true } },
              },
              orderBy: { startDate: "desc" },
            },
          },
        },
      },
      orderBy: { name: "asc" },
    });

    return {
      success: true,
      data: buildings
        .map((b) => ({
          id: b.id,
          name: b.name,
          city: b.city,
          tenants: b.lots.flatMap((lot) =>
            lot.leases.map((lease) => ({
              id: lease.tenant.id,
              name: getTenantDisplayName(lease.tenant),
              leaseId: lease.id,
              leaseLabel: lot.number ? `lot ${lot.number}` : undefined,
            }))
          ),
        }))
        .filter((b) => b.tenants.length > 0),
    };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifié" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    return { success: false, error: "Erreur lors du chargement des immeubles" };
  }
}

// ── Locataires du propriétaire actif (toutes sociétés rattachées) ───

export async function getOwnerTenantsWithLease(
  societyId: string
): Promise<ActionResult<TenantForLetter[]>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "LECTURE", module: "relances", permission: "read" });

    const activeSociety = await prisma.society.findUnique({
      where: { id: societyId },
      select: { proprietaireId: true, ownerId: true },
    });
    if (!activeSociety) return { success: false, error: "Société introuvable" };

    const ownerScope = activeSociety.proprietaireId
      ? { proprietaireId: activeSociety.proprietaireId }
      : activeSociety.ownerId
        ? { ownerId: activeSociety.ownerId }
        : { id: societyId };

    const societies = await prisma.society.findMany({
      where: {
        ...ownerScope,
        OR: [
          { ownerId: context.userId },
          { proprietaire: { userId: context.userId } },
          { userSocieties: { some: { userId: context.userId } } },
        ],
      },
      select: {
        id: true,
        name: true,
        tenants: {
          where: {
            isActive: true,
            deletedAt: null,
            email: { not: "" },
            leases: {
              some: { status: "EN_COURS", deletedAt: null, isThirdPartyManaged: false },
            },
          },
          select: {
            id: true,
            entityType: true,
            companyName: true,
            firstName: true,
            lastName: true,
            // A188 : tous les baux en cours, une entrée par bail — l'envoi reçoit ces identifiants.
            leases: {
              where: { status: "EN_COURS", deletedAt: null, isThirdPartyManaged: false },
              select: { id: true, lot: { select: { number: true, building: { select: { name: true } } } } },
              orderBy: { startDate: "desc" },
            },
          },
          orderBy: [{ companyName: "asc" }, { lastName: "asc" }, { firstName: "asc" }],
        },
      },
      orderBy: { name: "asc" },
    });

    return {
      success: true,
      data: societies.flatMap((society) =>
        society.tenants.flatMap((tenant) =>
          tenant.leases.map((lease) => ({
            id: tenant.id,
            name: getTenantDisplayName(tenant),
            firstName: tenant.firstName ?? "",
            lastName: tenant.lastName ?? "",
            leaseId: lease.id,
            leaseLabel: leaseLabel(lease),
            societyId: society.id,
            societyName: society.name,
          }))
        )
      ),
    };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifié" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    return { success: false, error: "Erreur lors du chargement des locataires du propriétaire" };
  }
}

// ── Récupérer la liste des modèles (builtins + customs) ────────

interface TemplateListItem {
  id: string;
  name: string;
  description: string;
  category: string;
  isCustom: boolean;
}

export async function getLetterTemplates(
  societyId: string
): Promise<ActionResult<{ templates: TemplateListItem[] }>> {
  try {
    await requireSocietyActionContext(societyId, { minRole: "LECTURE", module: "relances", permission: "read" });

    // Modèles prédéfinis
    const builtins: TemplateListItem[] = BUILTIN_TEMPLATES.map((t) => ({
      id: t.id,
      name: t.name,
      description: t.description,
      category: t.category,
      isCustom: false,
    }));

    // Modèles personnalisés de la société
    const customs = await prisma.letterTemplate.findMany({
      where: { societyId },
      orderBy: { name: "asc" },
    });

    const customItems: TemplateListItem[] = customs.map((c) => ({
      id: c.id,
      name: c.name,
      description: "Modèle personnalisé",
      category: "administratif",
      isCustom: true,
    }));

    return { success: true, data: { templates: [...builtins, ...customItems] } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifié" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    return { success: false, error: "Erreur lors du chargement des modèles" };
  }
}

// ── Auto-remplissage des variables depuis les données ───────────

/**
 * Données d'un destinataire pour le formulaire (A187) : lues en base pour CE locataire et CE bail
 * (`loadLetterRecipientData`). Un champ absent reste vide : le formulaire le signale.
 */
export async function getAutoFillData(
  societyId: string,
  tenantId?: string,
  leaseId?: string
): Promise<ActionResult<AutoFillData>> {
  try {
    await requireSocietyActionContext(societyId, { minRole: "LECTURE", module: "relances", permission: "read" });

    const lookup = await loadLetterRecipientData(societyId, { tenantId, leaseId });
    if (!lookup.ok) return { success: false, error: lookup.error };
    return { success: true, data: lookup.data };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifié" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    return { success: false, error: "Erreur lors du chargement des données" };
  }
}

// ── Génération du PDF ───────────────────────────────────────────

export async function generateLetter(
  societyId: string,
  input: { templateId: string; values: Record<string, string>; tenantId?: string; leaseId?: string }
): Promise<ActionResult<{ buffer: string; filename: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "relances", permission: "write" });

    const parsed = generateLetterSchema.safeParse(input);
    if (!parsed.success) {
      return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };
    }

    // Trouver le modèle (builtin ou custom)
    let subject: string;
    let bodyHtml: string;
    let templateVariables: LetterVariableLike[];
    const templateId = parsed.data.templateId;

    const builtin = BUILTIN_TEMPLATES.find((t) => t.id === templateId);
    if (builtin) {
      subject = builtin.subject;
      bodyHtml = builtin.bodyHtml;
      templateVariables = builtin.variables;
    } else {
      // Modèle personnalisé
      const custom = await prisma.letterTemplate.findFirst({
        where: { id: templateId, societyId },
      });
      if (!custom) return { success: false, error: "Modèle introuvable" };
      subject = custom.subject;
      bodyHtml = custom.bodyHtml;
      templateVariables = (custom.variables ?? []).map((key) => ({ key }));
    }

    // A187 : destinataire désigné → ses champs viennent de la base, jamais du formulaire.
    let values = parsed.data.values;
    if (parsed.data.tenantId || parsed.data.leaseId) {
      const lookup = await loadLetterRecipientData(societyId, {
        tenantId: parsed.data.tenantId,
        leaseId: parsed.data.leaseId,
      });
      if (!lookup.ok) return { success: false, error: lookup.error };
      const built = buildRecipientValues(values, templateVariables, lookup.data, { bodyHtml });
      if (built.missing.length > 0) {
        return { success: false, error: `Courrier non généré : ${missingRecipientFieldsMessage(built.missing)}` };
      }
      values = built.values;
    }

    // Interpoler les variables
    const interpolated = interpolateTemplate(bodyHtml, values);

    // Récupérer les infos société pour le PDF
    const society = await prisma.society.findUnique({
      where: { id: societyId },
      select: { name: true, siret: true },
    });

    const buffer = await generateLetterPdf({
      senderName: values.BAILLEUR_NOM ?? society?.name ?? "",
      senderAddress: values.BAILLEUR_ADRESSE ?? "",
      recipientName: values.LOCATAIRE_NOM ?? "",
      recipientAddress: values.LOCATAIRE_ADRESSE ?? "",
      date: values.DATE ?? new Date().toLocaleDateString("fr-FR"),
      lieu: values.LIEU ?? "",
      subject,
      bodyHtml: interpolated,
      societyName: society?.name,
      societySiret: society?.siret ?? undefined,
    });

    // Audit log
    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "Letter",
      entityId: templateId,
      details: { templateId, subject },
    });

    const ds = new Date().toISOString().slice(0, 10);
    const slug = templateId.replace(/_/g, "-");
    const filename = `courrier-${slug}-${ds}.pdf`;

    return {
      success: true,
      data: {
        buffer: buffer.toString("base64"),
        filename,
      },
    };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifié" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    return { success: false, error: "Erreur lors de la génération du courrier" };
  }
}

// ── Sauvegarde d'un modèle personnalisé ─────────────────────────

export async function saveCustomTemplate(
  societyId: string,
  input: { name: string; subject: string; bodyHtml: string; variables: string[] }
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "relances", permission: "write" });

    const parsed = saveCustomTemplateSchema.safeParse(input);
    if (!parsed.success) {
      return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };
    }

    const template = await prisma.letterTemplate.create({
      data: {
        societyId,
        name: parsed.data.name,
        subject: parsed.data.subject,
        bodyHtml: formatLetterHtml(parsed.data.bodyHtml),
        variables: parsed.data.variables,
      },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "LetterTemplate",
      entityId: template.id,
    });

    revalidatePath("/courriers");
    return { success: true, data: { id: template.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifié" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    return { success: false, error: "Erreur lors de la sauvegarde du modèle" };
  }
}

// ── Suppression d'un modèle personnalisé ────────────────────────

export async function deleteCustomTemplate(
  societyId: string,
  templateId: string
): Promise<ActionResult<void>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "relances", permission: "delete" });

    await prisma.letterTemplate.delete({
      where: { id: templateId, societyId },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "DELETE",
      entity: "LetterTemplate",
      entityId: templateId,
    });

    revalidatePath("/courriers");
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifié" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    return { success: false, error: "Erreur lors de la suppression" };
  }
}
