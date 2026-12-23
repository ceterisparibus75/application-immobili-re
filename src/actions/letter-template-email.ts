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
import { loadLetterRecipientData } from "@/lib/letter-recipient-data";
import {
  buildRecipientValues,
  missingRecipientFieldsMessage,
  type LetterVariableLike,
} from "@/lib/letter-recipient-values";
import {
  dispatchLetter,
  summarizeLetterDispatch,
  type ArchiveOutcome,
  type ArchivedLetter,
  type LetterDispatchOutcome,
  type LetterDispatchSummary,
} from "@/lib/letter-dispatch";
import { formatDateFr, toParisDayKey } from "@/lib/paris-date";
import { createClient } from "@supabase/supabase-js";
import {
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import { env } from "@/lib/env";

/**
 * Envoi des courriers par courriel (audit Codex du 16/12/2026, A186 à A189).
 *
 * - A187 : pour chaque destinataire, les champs du destinataire (nom, adresse, adresse du bien,
 *   dates du bail, loyer, charges) sont relus en base pour CE locataire et CE bail
 *   (`loadLetterRecipientData` + `buildRecipientValues`) ; les valeurs transmises par le
 *   formulaire pour ces champs sont ignorées. Champ requis absent → courrier non envoyé, signalé.
 * - A186 / A189 : chaque envoi passe par `dispatchLetter` (archivage du PDF, puis `deliverEmail`) :
 *   un refus de la messagerie est un échec avec son motif ; « envoyé » et « archivé » sont
 *   comptés séparément.
 * - A188 : envois groupés par bail (identifiants transmis par la sélection), un courrier par bail.
 */

const GROUP_EMAIL_CONCURRENCY = 4;

type LetterTemplateForEmail = { subject: string; bodyHtml: string; variables: LetterVariableLike[] };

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

async function loadTemplate(societyId: string, templateId: string): Promise<LetterTemplateForEmail | null> {
  const builtin = BUILTIN_TEMPLATES.find((t) => t.id === templateId);
  if (builtin) return { subject: builtin.subject, bodyHtml: builtin.bodyHtml, variables: builtin.variables };
  const custom = await prisma.letterTemplate.findFirst({ where: { id: templateId, societyId } });
  if (!custom) return null;
  return {
    subject: custom.subject,
    bodyHtml: custom.bodyHtml,
    variables: (custom.variables ?? []).map((key) => ({ key })),
  };
}

// ── Archivage du PDF dans Supabase + Document du locataire ─────

function storageClient() {
  const supabaseUrl = env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !supabaseKey) return null;
  return { supabase: createClient(supabaseUrl, supabaseKey), bucket: env.SUPABASE_STORAGE_BUCKET ?? "documents" };
}

async function archiveLetterPdf(
  societyId: string,
  tenantId: string,
  filename: string,
  buffer: Buffer,
  subject: string,
): Promise<ArchiveOutcome> {
  const storage = storageClient();
  if (!storage) return { ok: true, archive: null }; // Stockage non configuré

  const { supabase, bucket } = storage;
  const storagePath = `documents/${societyId}/courriers/${Date.now()}_${randomUUID()}_${filename}`;
  const { error: uploadError } = await supabase.storage
    .from(bucket)
    .upload(storagePath, buffer, { contentType: "application/pdf", upsert: false });
  if (uploadError) return { ok: false, error: uploadError.message };

  try {
    const document = await prisma.document.create({
      data: {
        societyId,
        tenantId,
        fileName: filename,
        fileUrl: storagePath,
        storagePath,
        fileSize: buffer.length,
        mimeType: "application/pdf",
        category: "courrier",
        description: `Courrier : ${subject}`,
      },
      select: { id: true },
    });
    return { ok: true, archive: { documentId: document.id, storagePath } };
  } catch (error) {
    // Pas de fichier orphelin : le PDF déposé est retiré si le document n'a pas été créé.
    await Promise.resolve(supabase.storage.from(bucket).remove([storagePath])).catch(() => undefined);
    throw error;
  }
}

async function unarchiveLetterPdf(societyId: string, archive: ArchivedLetter): Promise<void> {
  await prisma.document.deleteMany({ where: { id: archive.documentId, societyId } });
  const storage = storageClient();
  if (!storage) return;
  const { error } = await storage.supabase.storage.from(storage.bucket).remove([archive.storagePath]);
  if (error) throw new Error(error.message);
}

// ── Envoi d'un courrier à un destinataire (bail ou locataire) ──

type LetterRecipient = {
  tenant: {
    id: string;
    email: string | null;
    entityType?: string | null;
    companyName?: string | null;
    firstName?: string | null;
    lastName?: string | null;
  };
  leaseId: string | null;
};

async function sendLetterToRecipient(params: {
  societyId: string;
  society: { name: string; siret: string | null } | null;
  template: LetterTemplateForEmail;
  templateId: string;
  baseValues: Record<string, string>;
  recipient: LetterRecipient;
  userId: string;
  evidence: Record<string, unknown>;
}): Promise<LetterDispatchOutcome> {
  const { societyId, society, template, templateId, recipient } = params;
  const tenantName = getTenantDisplayName(recipient.tenant, "");
  const label = tenantName || "Locataire";
  const fail = (reason: string): LetterDispatchOutcome => ({
    recipient: label,
    sent: false,
    archived: false,
    error: `${label} : non envoyé, ${reason}`,
  });

  try {
    const email = recipient.tenant.email;
    if (!email) return fail("aucune adresse e-mail");

    const lookup = await loadLetterRecipientData(societyId, {
      tenantId: recipient.tenant.id,
      leaseId: recipient.leaseId,
    });
    if (!lookup.ok) return fail(lookup.error);

    const now = new Date();
    const built = buildRecipientValues(params.baseValues, template.variables, lookup.data, {
      bodyHtml: template.bodyHtml,
      today: formatDateFr(now),
    });
    if (built.missing.length > 0) return fail(missingRecipientFieldsMessage(built.missing));
    const values = built.values;

    const buffer = await generateLetterPdf({
      senderName: values.BAILLEUR_NOM ?? society?.name ?? "",
      senderAddress: values.BAILLEUR_ADRESSE ?? "",
      recipientName: values.LOCATAIRE_NOM ?? "",
      recipientAddress: values.LOCATAIRE_ADRESSE ?? "",
      date: values.DATE ?? formatDateFr(now),
      lieu: values.LIEU ?? "",
      subject: template.subject,
      bodyHtml: interpolateTemplate(template.bodyHtml, values),
      societyName: society?.name,
      societySiret: society?.siret ?? undefined,
    });
    const filename = `courrier-${templateId.replace(/_/g, "-")}-${toParisDayKey(now)}.pdf`;
    const leaseId = lookup.leaseId ?? recipient.leaseId ?? undefined;

    return await dispatchLetter({
      recipient: label,
      context: { societyId, tenantId: recipient.tenant.id, leaseId, templateId },
      archive: () => archiveLetterPdf(societyId, recipient.tenant.id, filename, buffer, template.subject),
      send: () =>
        sendLetterEmail({
          to: email,
          tenantName,
          subject: template.subject,
          societyName: society?.name ?? "",
          attachment: { filename, content: buffer },
          proofContext: {
            societyId,
            sentById: params.userId,
            entityType: "LETTER",
            entityId: templateId,
            tenantId: recipient.tenant.id,
            leaseId,
            recipientName: tenantName,
            evidence: { ...params.evidence, templateId, subject: template.subject, filename },
          },
        }),
      unarchive: (archive) => unarchiveLetterPdf(societyId, archive),
      linkProof: async (proofId, archive) => {
        await prisma.emailDeliveryProof.updateMany({
          where: { id: proofId, societyId },
          data: { attachmentStoragePath: archive.storagePath },
        });
      },
    });
  } catch (error) {
    return fail(error instanceof Error ? error.message : "erreur inconnue");
  }
}

/**
 * Génère un courrier PDF et l'envoie par email au locataire.
 * Sauvegarde aussi le PDF dans l'espace documents du locataire (portail).
 */
export async function sendLetterByEmail(
  societyId: string,
  input: { templateId: string; values: Record<string, string>; tenantId: string; leaseId?: string }
): Promise<ActionResult<{ archived: boolean; warning?: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "relances", permission: "write" });

    const parsed = generateLetterSchema.safeParse(input);
    if (!parsed.success) {
      return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };
    }

    const template = await loadTemplate(societyId, parsed.data.templateId);
    if (!template) return { success: false, error: "Modèle introuvable" };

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
          select: { id: true, isThirdPartyManaged: true },
        },
      },
    });
    if (!tenant?.email) return { success: false, error: "Le locataire n'a pas d'adresse email" };
    const leases = tenant.leases ?? [];
    const chosenLease = parsed.data.leaseId ? leases.find((lease) => lease.id === parsed.data.leaseId) : undefined;
    if (
      chosenLease?.isThirdPartyManaged ||
      (!chosenLease && leases.length > 0 && leases.every((lease) => lease.isThirdPartyManaged))
    ) {
      return { success: false, error: "Ce locataire est géré par un tiers et ne peut pas recevoir de courrier depuis MyGestia" };
    }

    const society = await prisma.society.findUnique({
      where: { id: societyId },
      select: { name: true, siret: true },
    });

    const emailQuotaError = await consumeEmailQuota(societyId);
    if (emailQuotaError) return { success: false, error: emailQuotaError };

    const outcome = await sendLetterToRecipient({
      societyId,
      society,
      template,
      templateId: parsed.data.templateId,
      baseValues: parsed.data.values,
      recipient: { tenant: { ...tenant, id: input.tenantId }, leaseId: parsed.data.leaseId ?? null },
      userId: context.userId,
      evidence: { route: "sendLetterByEmail" },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "Letter",
      entityId: parsed.data.templateId,
      details: {
        action: outcome.sent ? "email_sent" : "email_failed",
        tenantEmail: tenant.email,
        subject: template.subject,
        archived: outcome.archived,
        ...(outcome.error ? { error: outcome.error } : {}),
      },
    });

    if (!outcome.sent) return { success: false, error: outcome.error ?? "Erreur lors de l'envoi du courrier" };
    return { success: true, data: { archived: outcome.archived, ...(outcome.warning ? { warning: outcome.warning } : {}) } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifié" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    return { success: false, error: "Erreur lors de l'envoi du courrier" };
  }
}

/** Baux demandés par la sélection mais absents de la liste éligible : signalés, jamais remplacés. */
function missingLeaseErrors(requested: string[] | undefined, found: Set<string>): string[] {
  if (!requested) return [];
  const missing = requested.filter((id) => !found.has(id)).length;
  if (missing === 0) return [];
  return [
    `${missing} bail${missing > 1 ? "x" : ""} sélectionné${missing > 1 ? "s" : ""} n'${missing > 1 ? "sont" : "est"} plus éligible${missing > 1 ? "s" : ""} (résilié, supprimé, géré par un tiers ou locataire sans adresse e-mail) : aucun courrier envoyé`,
  ];
}

// ── Envoi groupé par immeuble ──────────────────────────────────

export async function sendLetterToBuilding(
  societyId: string,
  input: {
    templateId: string;
    buildingId: string;
    commonValues: Record<string, string>;
    /** Baux présentés à la sélection (A188) ; absent = tous les baux en cours de l'immeuble. */
    leaseIds?: string[];
  }
): Promise<ActionResult<LetterDispatchSummary>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "relances", permission: "write" });

    const template = await loadTemplate(societyId, input.templateId);
    if (!template) return { success: false, error: "Modèle introuvable" };

    // Baux en cours de l'immeuble : un courrier par bail (A188)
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
              orderBy: { startDate: "desc" },
            },
          },
        },
      },
    });

    if (!building) return { success: false, error: "Immeuble introuvable" };

    const requested = input.leaseIds ? new Set(input.leaseIds) : null;
    const recipients = building.lots
      .flatMap((lot) => lot.leases)
      .filter((lease) => (!requested || requested.has(lease.id)) && lease.tenant.email);

    if (recipients.length === 0) {
      return { success: false, error: "Aucun locataire avec email dans cet immeuble" };
    }

    // Plafond quotidien d'envoi : l'envoi groupé est réservé en entier ou refusé.
    const emailQuotaError = await consumeEmailQuota(societyId, recipients.length);
    if (emailQuotaError) return { success: false, error: emailQuotaError };

    const society = await prisma.society.findUnique({
      where: { id: societyId },
      select: { name: true, siret: true },
    });

    const outcomes: LetterDispatchOutcome[] = [];
    for (const lease of recipients) {
      outcomes.push(
        await sendLetterToRecipient({
          societyId,
          society,
          template,
          templateId: input.templateId,
          baseValues: input.commonValues,
          recipient: { tenant: lease.tenant, leaseId: lease.id },
          userId: context.userId,
          evidence: { route: "sendLetterToBuilding", buildingId: input.buildingId, buildingName: building.name },
        })
      );
    }

    const summary = summarizeLetterDispatch(outcomes);
    summary.errors.push(...missingLeaseErrors(input.leaseIds, new Set(recipients.map((lease) => lease.id))));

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
        sent: summary.sent,
        archived: summary.archived,
        errors: summary.errors.length,
        warnings: summary.warnings.length,
      },
    });

    return { success: true, data: summary };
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
    /** Baux présentés à la sélection (A188) ; absent = tous les baux éligibles. */
    leaseIds?: string[];
  }
): Promise<ActionResult<LetterDispatchSummary>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "relances", permission: "write" });

    const template = await loadTemplate(societyId, input.templateId);
    if (!template) return { success: false, error: "Modèle introuvable" };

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
    // A188 : un courrier par bail, sur les baux transmis par la sélection — plus de
    // dédoublonnage par locataire (qui gardait le plus ancien bail au lieu de celui affiché).
    const leases = await prisma.lease.findMany({
      where: {
        ...(input.leaseIds ? { id: { in: input.leaseIds } } : {}),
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

    if (leases.length === 0) {
      return { success: false, error: "Aucun locataire avec email pour ce propriétaire" };
    }

    // Plafond quotidien d'envoi, société par société, avant tout envoi.
    const countBySociety = new Map<string, number>();
    for (const lease of leases) {
      countBySociety.set(lease.societyId, (countBySociety.get(lease.societyId) ?? 0) + 1);
    }
    for (const [quotaSocietyId, count] of countBySociety) {
      const emailQuotaError = await consumeEmailQuota(quotaSocietyId, count);
      if (emailQuotaError) {
        const name = societyById.get(quotaSocietyId)?.name ?? "une société";
        return { success: false, error: `${name} : ${emailQuotaError}` };
      }
    }

    const outcomes = await mapWithConcurrency(leases, GROUP_EMAIL_CONCURRENCY, (lease) =>
      sendLetterToRecipient({
        societyId: lease.societyId,
        society: societyById.get(lease.societyId) ?? null,
        template,
        templateId: input.templateId,
        baseValues: input.commonValues,
        recipient: { tenant: lease.tenant, leaseId: lease.id },
        userId: context.userId,
        evidence: { route: "sendLetterToOwnerTenants", ownerSocietyId: societyId },
      })
    );

    const summary = summarizeLetterDispatch(outcomes);
    summary.errors.push(...missingLeaseErrors(input.leaseIds, new Set(leases.map((lease) => lease.id))));

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "Letter",
      entityId: input.templateId,
      details: {
        action: "owner_email_sent",
        sent: summary.sent,
        archived: summary.archived,
        errors: summary.errors.length,
        warnings: summary.warnings.length,
        societyCount: societies.length,
      },
    });

    return { success: true, data: summary };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifié" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    return { success: false, error: "Erreur lors de l'envoi aux locataires du propriétaire" };
  }
}
