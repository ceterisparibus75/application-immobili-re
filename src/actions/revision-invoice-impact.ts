"use server";

// Impact d'une révision de loyer validée sur les appels de loyer déjà
// générés pour des périodes qui recoupent ou suivent sa date d'effet.
//
// Règle métier : pas d'appel rétroactif sur des factures émises. Seuls les
// BROUILLONS sont recalculés ; les factures validées (numérotées, écriture
// comptable passée) ou envoyées sont uniquement listées pour régularisation
// manuelle (avoir + nouvelle facture, ou rappel sur une échéance suivante).

import { prisma } from "@/lib/prisma";
import { createAuditLog } from "@/lib/audit";
import { checkSubscriptionActive } from "@/lib/plan-limits";
import { ForbiddenError } from "@/lib/permissions";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/actions/society";
import {
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import { computeRentInvoiceDraft } from "./invoice-shared";
import {
  revisionInvoiceImpactSchema,
  recalculateDraftsForRevisionSchema,
} from "@/validations/revision-invoice-impact";
import type { InvoiceStatus } from "@/generated/prisma/client";
import { revalidateSocietyAnalytics } from "@/lib/revalidate-analytics";

/**
 * - RECALCULABLE : brouillon, recalculable par `recalculateDraftsForRevision`
 * - VALIDATED_UNSENT : validée (numéro attribué, écriture au journal des
 *   ventes) mais non envoyée — à annuler par avoir puis régénérer
 * - TO_REGULARIZE : facture envoyée / encaissée — à régulariser manuellement
 */
export type RevisionInvoiceImpactCategory = "RECALCULABLE" | "VALIDATED_UNSENT" | "TO_REGULARIZE";

export type RevisionInvoiceImpactItem = {
  invoiceId: string;
  invoiceNumber: string | null;
  status: InvoiceStatus;
  category: RevisionInvoiceImpactCategory;
  periodStart: string | null;
  periodEnd: string | null;
  sentAt: string | null;
  currentTotalHT: number;
  currentTotalTTC: number;
  /** Montant attendu avec le loyer révisé (null si non calculable) */
  expectedTotalHT: number | null;
  expectedTotalTTC: number | null;
  /** expectedTotalTTC - currentTotalTTC */
  differenceTTC: number | null;
  /** Le montant actuel diffère du montant attendu (écart > 1 centime) */
  changed: boolean;
};

export type RevisionInvoiceImpact = {
  revisionId: string;
  leaseId: string;
  effectiveDate: string;
  previousRentHT: number;
  newRentHT: number;
  recalculable: RevisionInvoiceImpactItem[];
  validatedUnsent: RevisionInvoiceImpactItem[];
  toRegularize: RevisionInvoiceImpactItem[];
};

const VALIDATED_UNSENT_STATUSES: InvoiceStatus[] = ["VALIDEE", "EN_ATTENTE"];

const round2 = (n: number): number => Math.round(n * 100) / 100;

function categorize(status: InvoiceStatus, sentAt: Date | null): RevisionInvoiceImpactCategory {
  if (status === "BROUILLON") return "RECALCULABLE";
  if (!sentAt && VALIDATED_UNSENT_STATUSES.includes(status)) return "VALIDATED_UNSENT";
  return "TO_REGULARIZE";
}

async function loadValidatedRevision(societyId: string, revisionId: string) {
  return prisma.rentRevision.findFirst({
    where: { id: revisionId, lease: { societyId } },
    select: {
      id: true,
      leaseId: true,
      effectiveDate: true,
      previousRentHT: true,
      newRentHT: true,
      isValidated: true,
    },
  });
}

/** Appels de loyer du bail dont la période se termine à/après la date d'effet. */
async function loadImpactedInvoices(societyId: string, leaseId: string, effectiveDate: Date) {
  return prisma.invoice.findMany({
    where: {
      societyId,
      leaseId,
      invoiceType: "APPEL_LOYER",
      status: { not: "ANNULEE" },
      periodStart: { not: null },
      periodEnd: { gte: effectiveDate },
    },
    orderBy: { periodStart: "asc" },
    select: {
      id: true,
      invoiceNumber: true,
      status: true,
      periodStart: true,
      periodEnd: true,
      sentAt: true,
      totalHT: true,
      totalTTC: true,
    },
  });
}

/**
 * Liste les appels de loyer impactés par une révision validée, avec ancien
 * et nouveau montant. Lecture seule.
 */
export async function getRevisionInvoiceImpact(
  societyId: string,
  revisionId: string
): Promise<ActionResult<RevisionInvoiceImpact>> {
  try {
    await requireSocietyActionContext(societyId, { minRole: "LECTURE", module: "facturation", permission: "read" });

    const parsed = revisionInvoiceImpactSchema.safeParse({ revisionId });
    if (!parsed.success) {
      return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };
    }

    const revision = await loadValidatedRevision(societyId, parsed.data.revisionId);
    if (!revision) return { success: false, error: "Révision introuvable" };
    if (!revision.isValidated) {
      return { success: false, error: "La révision doit être validée pour mesurer son impact sur la facturation" };
    }

    const invoices = await loadImpactedInvoices(societyId, revision.leaseId, revision.effectiveDate);

    const items: RevisionInvoiceImpactItem[] = [];
    for (const invoice of invoices) {
      // periodStart non null garanti par le filtre Prisma
      const periodStart = invoice.periodStart as Date;
      const draft = await computeRentInvoiceDraft(societyId, revision.leaseId, periodStart, invoice.periodEnd);
      const expectedTotalHT = draft ? round2(draft.totalHT) : null;
      const expectedTotalTTC = draft ? round2(draft.totalTTC) : null;
      const differenceTTC = expectedTotalTTC === null ? null : round2(expectedTotalTTC - invoice.totalTTC);
      items.push({
        invoiceId: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        status: invoice.status,
        category: categorize(invoice.status, invoice.sentAt),
        periodStart: periodStart.toISOString(),
        periodEnd: invoice.periodEnd?.toISOString() ?? null,
        sentAt: invoice.sentAt?.toISOString() ?? null,
        currentTotalHT: invoice.totalHT,
        currentTotalTTC: invoice.totalTTC,
        expectedTotalHT,
        expectedTotalTTC,
        differenceTTC,
        changed: differenceTTC !== null && Math.abs(differenceTTC) >= 0.01,
      });
    }

    return {
      success: true,
      data: {
        revisionId: revision.id,
        leaseId: revision.leaseId,
        effectiveDate: revision.effectiveDate.toISOString(),
        previousRentHT: revision.previousRentHT,
        newRentHT: revision.newRentHT,
        recalculable: items.filter((i) => i.category === "RECALCULABLE"),
        validatedUnsent: items.filter((i) => i.category === "VALIDATED_UNSENT"),
        toRegularize: items.filter((i) => i.category === "TO_REGULARIZE"),
      },
    };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[getRevisionInvoiceImpact]", error);
    return { success: false, error: "Erreur lors du calcul de l'impact de la révision" };
  }
}

/**
 * Recalcule les brouillons sélectionnés avec le loyer révisé. Seuls les
 * BROUILLONS du bail de la révision, dont la période recoupe ou suit la date
 * d'effet, sont modifiés ; les autres identifiants sont retournés dans
 * `skipped` avec la raison. Les lignes sont régénérées comme pour
 * « Actualiser le brouillon » (les lignes saisies à la main sont remplacées) ;
 * dates d'émission / d'échéance et période sont conservées.
 */
export async function recalculateDraftsForRevision(
  societyId: string,
  revisionId: string,
  invoiceIds: string[]
): Promise<ActionResult<{
  updated: Array<{ invoiceId: string; previousTotalTTC: number; totalTTC: number }>;
  skipped: Array<{ invoiceId: string; reason: string }>;
}>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "facturation", permission: "write" });

    const subCheck = await checkSubscriptionActive(societyId);
    if (!subCheck.active) return { success: false, error: subCheck.message };

    const parsed = recalculateDraftsForRevisionSchema.safeParse({ revisionId, invoiceIds });
    if (!parsed.success) {
      return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };
    }

    const revision = await loadValidatedRevision(societyId, parsed.data.revisionId);
    if (!revision) return { success: false, error: "Révision introuvable" };
    if (!revision.isValidated) {
      return { success: false, error: "La révision doit être validée avant de recalculer les brouillons" };
    }

    const requestedIds = [...new Set(parsed.data.invoiceIds)];
    const impacted = await loadImpactedInvoices(societyId, revision.leaseId, revision.effectiveDate);
    const impactedById = new Map(impacted.map((inv) => [inv.id, inv]));

    const skipped: Array<{ invoiceId: string; reason: string }> = [];
    const updates: Array<{
      invoiceId: string;
      previousTotalTTC: number;
      draft: NonNullable<Awaited<ReturnType<typeof computeRentInvoiceDraft>>>;
    }> = [];

    for (const invoiceId of requestedIds) {
      const invoice = impactedById.get(invoiceId);
      if (!invoice) {
        skipped.push({ invoiceId, reason: "Facture hors du périmètre de la révision" });
        continue;
      }
      if (invoice.status !== "BROUILLON") {
        skipped.push({
          invoiceId,
          reason: "Facture déjà validée ou émise : régularisation manuelle (pas d'appel rétroactif)",
        });
        continue;
      }
      const draft = await computeRentInvoiceDraft(
        societyId,
        revision.leaseId,
        invoice.periodStart as Date, // non null garanti par loadImpactedInvoices
        invoice.periodEnd,
      );
      if (!draft) {
        skipped.push({ invoiceId, reason: "Bail introuvable" });
        continue;
      }
      updates.push({ invoiceId, previousTotalTTC: invoice.totalTTC, draft });
    }

    if (updates.length > 0) {
      await prisma.$transaction(async (tx) => {
        for (const { invoiceId, draft } of updates) {
          // Garde-fou concurrence : ne modifie que si la facture est encore
          // un brouillon au moment de l'écriture.
          const { count } = await tx.invoice.updateMany({
            where: { id: invoiceId, societyId, status: "BROUILLON" },
            data: {
              totalHT: draft.totalHT,
              totalVAT: draft.totalVAT,
              totalTTC: draft.totalTTC,
              ...draft.managementFeeData,
            },
          });
          if (count === 0) throw new Error(`Brouillon ${invoiceId} modifié entre-temps`);
          await tx.invoiceLine.deleteMany({ where: { invoiceId } });
          await tx.invoiceLine.createMany({
            data: draft.invoiceLines.map((line) => ({ ...line, invoiceId })),
          });
        }
      });
    }

    const updated = updates.map((u) => ({
      invoiceId: u.invoiceId,
      previousTotalTTC: u.previousTotalTTC,
      totalTTC: u.draft.totalTTC,
    }));

    for (const u of updated) {
      await createAuditLog({
        societyId,
        userId: context.userId,
        action: "UPDATE",
        entity: "Invoice",
        entityId: u.invoiceId,
        details: {
          event: "RECALCULATE_FOR_RENT_REVISION",
          revisionId: revision.id,
          leaseId: revision.leaseId,
          previousTotalTTC: u.previousTotalTTC,
          totalTTC: u.totalTTC,
        },
      });
    }

    if (updated.length > 0) {
      revalidatePath("/facturation");
      revalidateSocietyAnalytics(societyId);
      for (const u of updated) revalidatePath(`/facturation/${u.invoiceId}`);
      revalidatePath(`/baux/${revision.leaseId}`);
      revalidatePath("/baux/revisions");
      revalidateSocietyAnalytics(societyId);
    }

    return { success: true, data: { updated, skipped } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[recalculateDraftsForRevision]", error);
    return { success: false, error: "Erreur lors du recalcul des brouillons" };
  }
}
