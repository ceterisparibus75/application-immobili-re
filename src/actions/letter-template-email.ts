"use server";

import { consumeEmailQuota } from "@/lib/email-quota";
import { randomUUID } from "crypto";
import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/permissions";
import { createAuditLog } from "@/lib/audit";
import type { ActionResult } from "./society";
import { generateLetterSchema } from "@/validations/letter-template";
import { BUILTIN_TEMPLATES, interpolateTemplate } from "@/lib/letter-templates";
import { generateLetterPdf } from "@/lib/letter-pdf";
import { sendLetterEmail } from "@/lib/email";
import { getTenantDisplayName } from "@/lib/tenant-format";
import { getAutoFillData } from "./letter-template";
import type { AutoFillData } from "./letter-template";
import { createClient } from "@supabase/supabase-js";
import {
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import { env } from "@/lib/env";

const TENANT_AUTO_FILL_KEYS = [
  "tenant_name",
  "tenant_address",
  "lot_address",
  "lease_start",
  "lease_end",
  "rent_amount",
  "charges_amount",
  "destination_bien",
];
const GROUP_EMAIL_CONCURRENCY = 4;

type TemplateVariableForEmail = { key: string; autoFill?: string };

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = [];
  let nextIndex = 0;

  async function runNext() {
    while (nextIndex < items.length) {
      const currentIndex = nextIndex++;
      results[currentIndex] = await worker(items[currentIndex]);
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, () => runNext())
  );

  return results;
}

function applyAutoFillValues(
  values: Record<string, string>,
  templateVariables: TemplateVariableForEmail[],
  autoFillData: AutoFillData,
  options: { preserveCommonValues: boolean }
) {
  for (const v of templateVariables) {
    if (
      options.preserveCommonValues &&
      values[v.key] &&
      !TENANT_AUTO_FILL_KEYS.includes(v.autoFill ?? "")
    ) {
      continue; // Garder les valeurs communes déjà saisies (bailleur, date, lieu…)
    }
    switch (v.autoFill) {
      case "society_name": values[v.key] = autoFillData.societyName; break;
      case "society_address": values[v.key] = autoFillData.societyAddress; break;
      case "society_siret": values[v.key] = autoFillData.societySiret; break;
      case "today": values[v.key] = new Date().toLocaleDateString("fr-FR", { timeZone: "Europe/Paris" }); break;
      case "tenant_name": if (autoFillData.tenantName) values[v.key] = autoFillData.tenantName; break;
      case "tenant_address": if (autoFillData.tenantAddress) values[v.key] = autoFillData.tenantAddress; break;
      case "lot_address": if (autoFillData.lotAddress) values[v.key] = autoFillData.lotAddress; break;
      case "lease_start": if (autoFillData.leaseStart) values[v.key] = autoFillData.leaseStart; break;
      case "lease_end": if (autoFillData.leaseEnd) values[v.key] = autoFillData.leaseEnd; break;
      case "rent_amount": if (autoFillData.rentAmount) values[v.key] = autoFillData.rentAmount; break;
      case "charges_amount": if (autoFillData.chargesAmount) values[v.key] = autoFillData.chargesAmount; break;
      case "destination_bien": values[v.key] = autoFillData.destinationBien ?? "logement"; break;
    }
  }
}

// ── Upload PDF courrier dans Supabase + création Document ───────

async function saveLetterDocument(
  societyId: string,
  tenantId: string,
  filename: string,
  buffer: Buffer,
  subject: string,
): Promise<string | null> {
  const supabaseUrl = env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !supabaseKey) return null; // Supabase non configuré, on skip

  const supabase = createClient(supabaseUrl, supabaseKey);
  const bucket = env.SUPABASE_STORAGE_BUCKET ?? "documents";
  const storagePath = `documents/${societyId}/courriers/${Date.now()}_${randomUUID()}_${filename}`;

  const { error: uploadError } = await supabase.storage
    .from(bucket)
    .upload(storagePath, buffer, { contentType: "application/pdf", upsert: false });

  if (uploadError) {
    console.error("[saveLetterDocument] Upload error:", uploadError.message);
    return null;
  }

  const { data: signedData } = await supabase.storage
    .from(bucket)
    .createSignedUrl(storagePath, 24 * 3600); // 24h

  await prisma.document.create({
    data: {
      societyId,
      tenantId,
      fileName: filename,
      fileUrl: signedData?.signedUrl ?? storagePath,
      storagePath,
      fileSize: buffer.length,
      mimeType: "application/pdf",
      category: "courrier",
      description: `Courrier : ${subject}`,
    },
  });

  return storagePath;
}

/**
 * Génère un courrier PDF et l'envoie par email au locataire.
 * Sauvegarde aussi le PDF dans l'espace documents du locataire (portail).
 */
export async function sendLetterByEmail(
  societyId: string,
  input: { templateId: string; values: Record<string, string>; tenantId: string }
): Promise<ActionResult<void>> {
  try {
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

    const parsed = generateLetterSchema.safeParse(input);
    if (!parsed.success) {
      return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };
    }

    // Trouver le modèle
    const builtin = BUILTIN_TEMPLATES.find((t) => t.id === parsed.data.templateId);
    let subject: string;
    let bodyHtml: string;

    if (builtin) {
      subject = builtin.subject;
      bodyHtml = builtin.bodyHtml;
    } else {
      const custom = await prisma.letterTemplate.findFirst({
        where: { id: parsed.data.templateId, societyId },
      });
      if (!custom) return { success: false, error: "Modèle introuvable" };
      subject = custom.subject;
      bodyHtml = custom.bodyHtml;
    }

    // Récupérer l'email du locataire
    const tenant = await prisma.tenant.findFirst({
      where: { id: input.tenantId, societyId, deletedAt: null },
      select: {
        email: true,
        entityType: true,
        companyName: true,
        firstName: true,
        lastName: true,
        leases: {
          where: { status: "EN_COURS", deletedAt: null },
          select: { isThirdPartyManaged: true },
        },
      },
    });
    if (!tenant?.email) return { success: false, error: "Le locataire n'a pas d'adresse email" };
    if (
      tenant.leases?.length > 0 &&
      tenant.leases.every((lease) => lease.isThirdPartyManaged)
    ) {
      return { success: false, error: "Ce locataire est géré par un tiers et ne peut pas recevoir de courrier depuis MyGestia" };
    }

    // Récupérer les infos société
    const society = await prisma.society.findUnique({
      where: { id: societyId },
      select: { name: true, siret: true },
    });

    // Interpoler et générer le PDF
    const interpolated = interpolateTemplate(bodyHtml, parsed.data.values);
    const buffer = await generateLetterPdf({
      senderName: parsed.data.values.BAILLEUR_NOM ?? society?.name ?? "",
      senderAddress: parsed.data.values.BAILLEUR_ADRESSE ?? "",
      recipientName: parsed.data.values.LOCATAIRE_NOM ?? "",
      recipientAddress: parsed.data.values.LOCATAIRE_ADRESSE ?? "",
      date: parsed.data.values.DATE ?? new Date().toLocaleDateString("fr-FR"),
      lieu: parsed.data.values.LIEU ?? "",
      subject,
      bodyHtml: interpolated,
      societyName: society?.name,
      societySiret: society?.siret ?? undefined,
    });

    const ds = new Date().toISOString().slice(0, 10);
    const slug = parsed.data.templateId.replace(/_/g, "-");
    const filename = `courrier-${slug}-${ds}.pdf`;

    const emailQuotaError = await consumeEmailQuota(societyId);
    if (emailQuotaError) return { success: false, error: emailQuotaError };

    // Envoyer l'email avec le template HTML professionnel
    const tenantName = getTenantDisplayName(tenant, "");
    const emailResult = await sendLetterEmail({
      to: tenant.email,
      tenantName,
      subject,
      societyName: society?.name ?? "",
      attachment: { filename, content: buffer },
      proofContext: {
        societyId,
        sentById: context.userId,
        entityType: "LETTER",
        entityId: parsed.data.templateId,
        tenantId: input.tenantId,
        recipientName: tenantName,
        evidence: {
          route: "sendLetterByEmail",
          templateId: parsed.data.templateId,
          subject,
          filename,
        },
      },
    });

    // Sauvegarder le PDF dans l'espace documents du locataire (portail)
    const storagePath = await saveLetterDocument(societyId, input.tenantId, filename, buffer, subject);
    if (emailResult?.proofId && storagePath) {
      await prisma.emailDeliveryProof.updateMany({
        where: { id: emailResult.proofId, societyId },
        data: { attachmentStoragePath: storagePath },
      });
    }

    // Audit log
    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "Letter",
      entityId: parsed.data.templateId,
      details: { action: "email_sent", tenantEmail: tenant.email, subject },
    });

    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifié" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    return { success: false, error: "Erreur lors de l'envoi du courrier" };
  }
}

// ── Envoi groupé par immeuble ──────────────────────────────────

export async function sendLetterToBuilding(
  societyId: string,
  input: {
    templateId: string;
    buildingId: string;
    commonValues: Record<string, string>;
  }
): Promise<ActionResult<{ sent: number; errors: string[] }>> {
  try {
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

    // Trouver le modèle
    const builtin = BUILTIN_TEMPLATES.find((t) => t.id === input.templateId);
    let subject: string;
    let bodyHtml: string;
    let templateVariables: { key: string; autoFill?: string }[] = [];

    if (builtin) {
      subject = builtin.subject;
      bodyHtml = builtin.bodyHtml;
      templateVariables = builtin.variables;
    } else {
      const custom = await prisma.letterTemplate.findFirst({
        where: { id: input.templateId, societyId },
      });
      if (!custom) return { success: false, error: "Modèle introuvable" };
      subject = custom.subject;
      bodyHtml = custom.bodyHtml;
    }

    // Récupérer les locataires actifs de l'immeuble
    const building = await prisma.building.findFirst({
      where: { id: input.buildingId, societyId },
      select: {
        name: true,
        lots: {
          select: {
            leases: {
              where: { status: "EN_COURS", deletedAt: null, isThirdPartyManaged: false },
              select: {
                id: true,
                tenant: { select: { id: true, entityType: true, companyName: true, firstName: true, lastName: true, email: true } },
              },
              take: 1,
            },
          },
        },
      },
    });

    if (!building) return { success: false, error: "Immeuble introuvable" };

    const tenantLeases = building.lots
      .filter((l) => l.leases.length > 0 && l.leases[0].tenant.email)
      .map((l) => ({ tenant: l.leases[0].tenant, leaseId: l.leases[0].id }));

    if (tenantLeases.length === 0) {
      return { success: false, error: "Aucun locataire avec email dans cet immeuble" };
    }

    // Plafond quotidien d'envoi : l'envoi groupé est réservé en entier ou refusé.
    const emailQuotaError = await consumeEmailQuota(societyId, tenantLeases.length);
    if (emailQuotaError) return { success: false, error: emailQuotaError };

    const society = await prisma.society.findUnique({
      where: { id: societyId },
      select: { name: true, siret: true },
    });

    let sent = 0;
    const errors: string[] = [];

    for (const { tenant, leaseId } of tenantLeases) {
      try {
        // Auto-remplir les variables spécifiques au locataire
        const autoFillResult = await getAutoFillData(societyId, tenant.id, leaseId);
        const autoFillData = autoFillResult.success ? autoFillResult.data : null;

        const values: Record<string, string> = { ...input.commonValues };
        if (autoFillData) {
          applyAutoFillValues(values, templateVariables, autoFillData, { preserveCommonValues: true });
        }

        // Générer le PDF personnalisé
        const interpolated = interpolateTemplate(bodyHtml, values);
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

        const ds = new Date().toISOString().slice(0, 10);
        const slug = input.templateId.replace(/_/g, "-");
        const filename = `courrier-${slug}-${ds}.pdf`;

        const tenantName = getTenantDisplayName(tenant, "");
        const emailResult = await sendLetterEmail({
          to: tenant.email!,
          tenantName,
          subject,
          societyName: society?.name ?? "",
          attachment: { filename, content: buffer },
          proofContext: {
            societyId,
            sentById: context.userId,
            entityType: "LETTER",
            entityId: input.templateId,
            tenantId: tenant.id,
            leaseId,
            recipientName: tenantName,
            evidence: {
              route: "sendLetterToBuilding",
              templateId: input.templateId,
              buildingId: input.buildingId,
              buildingName: building.name,
              subject,
              filename,
            },
          },
        });

        // Sauvegarder dans l'espace documents du locataire
        const storagePath = await saveLetterDocument(societyId, tenant.id, filename, buffer, subject);
        if (emailResult?.proofId && storagePath) {
          await prisma.emailDeliveryProof.updateMany({
            where: { id: emailResult.proofId, societyId },
            data: { attachmentStoragePath: storagePath },
          });
        }

        sent++;
      } catch (e) {
        const tenantName = getTenantDisplayName(tenant, "");
        errors.push(`${tenantName}: ${e instanceof Error ? e.message : "Erreur inconnue"}`);
      }
    }

    // Audit log
    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "Letter",
      entityId: input.templateId,
      details: {
        action: "building_email_sent",
        buildingId: input.buildingId,
        buildingName: building.name,
        sent,
        errors: errors.length,
      },
    });

    return { success: true, data: { sent, errors } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifié" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    return { success: false, error: "Erreur lors de l'envoi groupé" };
  }
}

// ── Envoi groupé à tous les locataires d'un propriétaire ────────

export async function sendLetterToOwnerTenants(
  societyId: string,
  input: {
    templateId: string;
    commonValues: Record<string, string>;
  }
): Promise<ActionResult<{ sent: number; errors: string[] }>> {
  try {
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

    const builtin = BUILTIN_TEMPLATES.find((t) => t.id === input.templateId);
    let subject: string;
    let bodyHtml: string;
    let templateVariables: TemplateVariableForEmail[] = [];

    if (builtin) {
      subject = builtin.subject;
      bodyHtml = builtin.bodyHtml;
      templateVariables = builtin.variables;
    } else {
      const custom = await prisma.letterTemplate.findFirst({
        where: { id: input.templateId, societyId },
      });
      if (!custom) return { success: false, error: "Modèle introuvable" };
      subject = custom.subject;
      bodyHtml = custom.bodyHtml;
    }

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
          {
            userSocieties: {
              some: {
                userId: context.userId,
                role: { in: ["SUPER_ADMIN", "ADMIN_SOCIETE", "GESTIONNAIRE"] },
              },
            },
          },
        ],
      },
      select: { id: true, name: true, siret: true },
      orderBy: { name: "asc" },
    });

    const societyIds = societies.map((society) => society.id);
    if (societyIds.length === 0) {
      return { success: false, error: "Aucune société accessible pour ce propriétaire" };
    }

    const societyById = new Map(societies.map((society) => [society.id, society]));
    const leases = await prisma.lease.findMany({
      where: {
        societyId: { in: societyIds },
        status: "EN_COURS",
        deletedAt: null,
        isThirdPartyManaged: false,
        tenant: { isActive: true, deletedAt: null, email: { not: "" } },
      },
      select: {
        id: true,
        societyId: true,
        tenant: {
          select: {
            id: true,
            entityType: true,
            companyName: true,
            firstName: true,
            lastName: true,
            email: true,
          },
        },
      },
      orderBy: [{ societyId: "asc" }, { startDate: "desc" }],
    });

    const tenantLeases = Array.from(
      new Map(leases.map((lease) => [lease.tenant.id, lease])).values()
    );

    if (tenantLeases.length === 0) {
      return { success: false, error: "Aucun locataire avec email pour ce propriétaire" };
    }

    // Plafond quotidien d'envoi, société par société, avant tout envoi.
    const countBySociety = new Map<string, number>();
    for (const lease of tenantLeases) {
      countBySociety.set(lease.societyId, (countBySociety.get(lease.societyId) ?? 0) + 1);
    }
    for (const [quotaSocietyId, count] of countBySociety) {
      const emailQuotaError = await consumeEmailQuota(quotaSocietyId, count);
      if (emailQuotaError) {
        const name = societyById.get(quotaSocietyId)?.name ?? "une société";
        return { success: false, error: `${name} : ${emailQuotaError}` };
      }
    }

    const sendResults = await mapWithConcurrency(
      tenantLeases,
      GROUP_EMAIL_CONCURRENCY,
      async (lease) => {
        const { tenant } = lease;
        const society = societyById.get(lease.societyId);

        try {
          const autoFillResult = await getAutoFillData(lease.societyId, tenant.id, lease.id);
          const autoFillData = autoFillResult.success ? autoFillResult.data : null;

          const values: Record<string, string> = { ...input.commonValues };
          if (autoFillData) {
            applyAutoFillValues(values, templateVariables, autoFillData, { preserveCommonValues: false });
          }

          const interpolated = interpolateTemplate(bodyHtml, values);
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

          const ds = new Date().toISOString().slice(0, 10);
          const slug = input.templateId.replace(/_/g, "-");
          const filename = `courrier-${slug}-${ds}.pdf`;

          const tenantName = getTenantDisplayName(tenant, "");
          const emailResult = await sendLetterEmail({
            to: tenant.email!,
            tenantName,
            subject,
            societyName: society?.name ?? "",
            attachment: { filename, content: buffer },
            proofContext: {
              societyId: lease.societyId,
              sentById: context.userId,
              entityType: "LETTER",
              entityId: input.templateId,
              tenantId: tenant.id,
              leaseId: lease.id,
              recipientName: tenantName,
              evidence: {
                route: "sendLetterToOwnerTenants",
                templateId: input.templateId,
                ownerSocietyId: societyId,
                subject,
                filename,
              },
            },
          });

          const storagePath = await saveLetterDocument(lease.societyId, tenant.id, filename, buffer, subject);
          if (emailResult?.proofId && storagePath) {
            await prisma.emailDeliveryProof.updateMany({
              where: { id: emailResult.proofId, societyId: lease.societyId },
              data: { attachmentStoragePath: storagePath },
            });
          }

          return { ok: true as const };
        } catch (e) {
          const tenantName = getTenantDisplayName(tenant, "");
          return {
            ok: false as const,
            error: `${tenantName}: ${e instanceof Error ? e.message : "Erreur inconnue"}`,
          };
        }
      }
    );

    const sent = sendResults.filter((result) => result.ok).length;
    const errors = sendResults.flatMap((result) => result.ok ? [] : [result.error]);

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "Letter",
      entityId: input.templateId,
      details: {
        action: "owner_email_sent",
        sent,
        errors: errors.length,
        societyCount: societies.length,
      },
    });

    return { success: true, data: { sent, errors } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifié" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    return { success: false, error: "Erreur lors de l'envoi aux locataires du propriétaire" };
  }
}
