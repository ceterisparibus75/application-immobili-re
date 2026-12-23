"use server";

import { computeCreditNoteSurplus, creditNoteSignError, creditNoteSurplusMessage, hasCreditNoteSurplus } from "@/lib/credit-note-guards";
import { prisma } from "@/lib/prisma";
import { invoiceTotalsFromLines, roundCents, roundInvoiceLines } from "@/lib/invoice-rounding";
import { ForbiddenError } from "@/lib/permissions";
import { checkSubscriptionActive } from "@/lib/plan-limits";
import { createAuditLog } from "@/lib/audit";
import {
  createInvoiceSchema,
  generateInvoiceFromLeaseSchema,
  generateBatchInvoicesSchema,
  createCreditNoteSchema,
  type CreateInvoiceInput,
  type GenerateInvoiceFromLeaseInput,
  type GenerateBatchInvoicesInput,
  type CreateCreditNoteInput,
} from "@/validations/invoice";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { ActionResult } from "@/actions/society";
import {
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import { LeaseTenantChangedError, shareLockLeaseHolder, TENANT_LOCK_TX_OPTIONS } from "@/lib/tenant-locks";
import {
  computeLines,
  computePeriodDates,
  computeManagementFee,
  buildRentCallLines,
  computeInvoicePreview,
  computeRentInvoiceDraft,
  findBlockingRentCallForPart,
  rentCallDueDate,
  rentCallHistorySelect,
  rentCallParts,
  type InvoicePreview,
  type InvoicePreviewLine,
  type RentCallPart,
} from "./invoice-shared";
import {
  findPeriodExclusion,
  INVOICE_GENERATION_EXCLUSION_SELECT,
  invoiceGenerationExclusionWhere,
} from "@/lib/invoice-generation-exclusion";
import { rentAmendmentsSelect, validatedRevisionsSelect } from "@/lib/rent-period";
import { revalidateSocietyAnalytics } from "@/lib/revalidate-analytics";
import { findBlockingRentCall, lockLeaseRentCalls, RENT_CALL_GUARD_SELECT, rentCallDuplicateMessage, rentCallGuardWhere } from "@/lib/rent-call-guard";

const invoiceGenerationExclusionSchema = z.object({
  leaseId: z.string().cuid(),
  periodMonth: z.string().regex(/^\d{4}-\d{2}$/),
  reason: z.string().trim().min(1).max(500).optional(),
});

const cancelInvoiceGenerationExclusionSchema = z.object({
  exclusionId: z.string().cuid(),
});

export async function createInvoice(
  societyId: string,
  input: CreateInvoiceInput
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "facturation", permission: "write" });

    const subCheck = await checkSubscriptionActive(societyId);
    if (!subCheck.active) return { success: false, error: subCheck.message };

    const parsed = createInvoiceSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e: { message: string }) => e.message).join(", "),
      };
    }

    if (parsed.data.invoiceType === "REGULARISATION_CHARGES") {
      return { success: false, error: "Générez la régularisation depuis Charges → Comptes rendus." };
    }

    const tenant = await prisma.tenant.findFirst({
      where: { id: parsed.data.tenantId, societyId, isActive: true },
    });
    if (!tenant) return { success: false, error: "Locataire introuvable" };

    // Le bail éventuel doit appartenir à la société et au locataire facturé.
    if (parsed.data.leaseId) {
      const lease = await prisma.lease.findFirst({
        where: { id: parsed.data.leaseId, societyId, tenantId: tenant.id },
        select: { id: true },
      });
      if (!lease) return { success: false, error: "Bail introuvable" };
    }

    // Garde-fou : la date d'échéance ne peut pas être antérieure à la date
    // d'émission (= aujourd'hui pour les factures manuelles). Comparaison
    // au jour près — on tolère une échéance = jour d'émission.
    const issueDate = new Date();
    const dueDate = new Date(parsed.data.dueDate);
    const issueDay = new Date(issueDate.getFullYear(), issueDate.getMonth(), issueDate.getDate());
    const dueDay = new Date(dueDate.getFullYear(), dueDate.getMonth(), dueDate.getDate());
    if (dueDay.getTime() < issueDay.getTime()) {
      return {
        success: false,
        error: "La date d'échéance ne peut pas être antérieure à la date d'émission.",
      };
    }

    const computedLines = computeLines(parsed.data.lines);
    const { totalHT, totalVAT, totalTTC } = invoiceTotalsFromLines(computedLines);

    // Garde-fou : un avoir porte un montant négatif (src/lib/credit-note-guards.ts).
    if (parsed.data.invoiceType === "AVOIR") {
      const signError = creditNoteSignError(totalTTC);
      if (signError) return { success: false, error: signError };
    }

    const invoice = await prisma.invoice.create({
      data: {
        societyId,
        tenantId: parsed.data.tenantId,
        leaseId: parsed.data.leaseId ?? null,
        invoiceType: parsed.data.invoiceType,
        status: "BROUILLON",
        issueDate,
        dueDate,
        periodStart: parsed.data.periodStart ? new Date(parsed.data.periodStart) : null,
        periodEnd: parsed.data.periodEnd ? new Date(parsed.data.periodEnd) : null,
        totalHT,
        totalVAT,
        totalTTC,
        note: tenant.defaultInvoiceNote ?? null,
        lines: { create: computedLines },
      },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "Invoice",
      entityId: invoice.id,
      details: { totalTTC, tenantId: parsed.data.tenantId },
    });

    revalidatePath("/facturation");
    revalidateSocietyAnalytics(societyId);
    if (parsed.data.leaseId) revalidatePath(`/baux/${parsed.data.leaseId}`);

    return { success: true, data: { id: invoice.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[createInvoice]", error);
    return { success: false, error: "Erreur lors de la création de la facture" };
  }
}

export async function previewInvoiceFromLease(
  societyId: string,
  input: GenerateInvoiceFromLeaseInput
): Promise<ActionResult<InvoicePreview>> {
  try {
    await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "facturation", permission: "read" });

    const parsed = generateInvoiceFromLeaseSchema.safeParse(input);
    if (!parsed.success)
      return { success: false, error: parsed.error.errors.map((e: { message: string }) => e.message).join(", ") };

    const preview = await computeInvoicePreview(societyId, parsed.data.leaseId, parsed.data.periodMonth);
    if (!preview) return { success: false, error: "Bail actif introuvable" };

    return { success: true, data: preview };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[previewInvoiceFromLease]", error);
    return { success: false, error: "Erreur lors de la prévisualisation" };
  }
}

export async function previewBatchInvoices(
  societyId: string,
  input: GenerateBatchInvoicesInput
): Promise<ActionResult<InvoicePreview[]>> {
  try {
    await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "facturation", permission: "read" });

    const parsed = generateBatchInvoicesSchema.safeParse(input);
    if (!parsed.success)
      return { success: false, error: parsed.error.errors.map((e: { message: string }) => e.message).join(", ") };

    const leaseIds = parsed.data.leaseIds?.length
      ? parsed.data.leaseIds
      : (await prisma.lease.findMany({ where: { societyId, status: "EN_COURS" }, select: { id: true } })).map((l) => l.id);

    const previews: InvoicePreview[] = [];
    for (const leaseId of leaseIds) {
      const preview = await computeInvoicePreview(societyId, leaseId, parsed.data.periodMonth);
      if (preview) previews.push(preview);
    }

    return { success: true, data: previews };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[previewBatchInvoices]", error);
    return { success: false, error: "Erreur lors de la prévisualisation" };
  }
}

/**
 * Génère un appel de loyer pour un bail sur une période donnée.
 * Inclut les provisions sur charges actives.
 */
export async function generateInvoiceFromLease(
  societyId: string,
  input: GenerateInvoiceFromLeaseInput
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "facturation", permission: "write" });

    const parsed = generateInvoiceFromLeaseSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e: { message: string }) => e.message).join(", "),
      };
    }

    const lease = await prisma.lease.findFirst({
      where: { id: parsed.data.leaseId, societyId, status: "EN_COURS" },
      select: {
        id: true,
        tenantId: true,
        tenant: { select: { defaultInvoiceNote: true } },
        startDate: true,
        entryDate: true,
        endDate: true,
        exitDate: true,
        status: true,
        paymentFrequency: true,
        billingTerm: true,
        currentRentHT: true,
        vatApplicable: true,
        vatRate: true,
        rentFreeMonths: true,
        progressiveRent: true,
        rentSteps: {
          orderBy: { position: "asc" as const },
          select: { startDate: true, endDate: true, rentHT: true },
        },
        rentRevisions: validatedRevisionsSelect,
        amendments: rentAmendmentsSelect,
        isThirdPartyManaged: true,
        managementFeeType: true,
        managementFeeValue: true,
        managementFeeBasis: true,
        managementFeeVatRate: true,
        ...rentCallHistorySelect,
        lot: {
          select: {
            number: true,
            building: { select: { name: true } },
          },
        },
      },
    });

    if (!lease) return { success: false, error: "Bail actif introuvable" };

    const { periodStart, periodEnd } = computePeriodDates(
      parsed.data.periodMonth,
      lease.paymentFrequency
    );

    // Un seul appel de loyer actif par bail et par période (src/lib/rent-call-guard.ts) :
    // un appel annulé ou neutralisé par un avoir total ne bloque pas la réémission.
    const candidates = await prisma.invoice.findMany({
      where: rentCallGuardWhere(societyId, lease.id, { from: periodStart, to: periodEnd }),
      select: RENT_CALL_GUARD_SELECT,
    });

    const lotLabel = lease.lot
      ? `${lease.lot.building.name} – Lot ${lease.lot.number}`
      : "Lot non précisé";

    const periodLabel = periodStart.toLocaleDateString("fr-FR", {
      month: "long",
      year: "numeric",
    });

    // Une part par titulaire de la période facturée (A88) : sans transfert en
    // cours de période, une seule part. Loyer et provisions proratisés aux
    // jours réellement occupés : mêmes lignes que l'aperçu.
    const parts = rentCallParts(lease, periodStart, periodEnd, false);
    const pending = parts.filter((part) => !findBlockingRentCallForPart(candidates, { periodStart, periodEnd }, part));
    if (pending.length === 0) {
      const existing = findBlockingRentCall(candidates, { periodStart, periodEnd }, "contained");
      return { success: false, error: existing ? rentCallDuplicateMessage(existing) : "Aucun appel à générer pour cette période" };
    }

    // Période « facturée ailleurs » : prédicat partagé avec la génération par
    // lot et la tâche quotidienne (A92).
    const exclusions = await prisma.invoiceGenerationExclusion.findMany({
      where: invoiceGenerationExclusionWhere(societyId, lease.id, { from: periodStart, to: periodEnd }),
      select: INVOICE_GENERATION_EXCLUSION_SELECT,
    });
    if (findPeriodExclusion(exclusions, { leaseId: lease.id, periodStart, periodEnd })) {
      return {
        success: false,
        error: "Ce bail est marqué comme facturé ailleurs pour cette période",
      };
    }

    // Lignes calculées avant la transaction (lectures éventuelles des révisions).
    const prepared: Array<{ part: RentCallPart; rentHT: number; chargesHT: number; lines: InvoicePreviewLine[] }> = [];
    for (const part of pending) {
      const { rentHT, chargesHT, lines } = await buildRentCallLines({
        lease, prorated: part.prorated, periodStart, periodEnd, lotLabel, periodLabel,
      });
      prepared.push({ part, rentHT, chargesHT, lines });
    }

    // Verrou du bail (A516, décision du 16/12/2026) : même verrou que la tâche
    // quotidienne, puis nouvelle lecture des appels actifs sous ce verrou.
    const outcome = await prisma.$transaction(async (tx) => {
      await lockLeaseRentCalls(tx, lease.id);
      // Bail FOR SHARE, titulaire relu (fusion de locataires en cours attendue,
      // puis refus si le titulaire a changé) — après le verrou consultatif.
      await shareLockLeaseHolder(tx, lease.id, lease.tenantId);
      const fresh = await tx.invoice.findMany({
        where: rentCallGuardWhere(societyId, lease.id, { from: periodStart, to: periodEnd }),
        select: RENT_CALL_GUARD_SELECT,
      });
      const toCreate = prepared.filter(({ part }) => !findBlockingRentCallForPart(fresh ?? [], { periodStart, periodEnd }, part));
      if (toCreate.length === 0) {
        const existing = findBlockingRentCall(fresh ?? [], { periodStart, periodEnd }, "contained");
        return { error: existing ? rentCallDuplicateMessage(existing) : "Aucun appel à générer pour cette période" } as const;
      }
      const ids: string[] = [];
      let sumTTC = 0;
      for (const { part, rentHT, chargesHT, lines: invoiceLines } of toCreate) {
        const { totalHT: partHT, totalVAT: partVAT, totalTTC: partTTC } = invoiceTotalsFromLines(invoiceLines);
        sumTTC = roundCents(sumTTC + partTTC);
        // Échéance : règle unique avec la tâche quotidienne (décision du 16/12/2026) —
        // à échoir, la 1ʳᵉ période partielle est exigible au jour d'entrée.
        const dueDate = rentCallDueDate(
          part.split ? part : { ...part, periodStart, periodEnd },
          lease.billingTerm,
        );
        const fee = lease.isThirdPartyManaged ? computeManagementFee(lease, rentHT, chargesHT, partTTC) : null;
        const invoice = await tx.invoice.create({
          data: {
            societyId,
            tenantId: part.tenantId,
            leaseId: lease.id,
            invoiceType: "APPEL_LOYER",
            status: "BROUILLON",
            issueDate: new Date(),
            dueDate,
            periodStart: part.split ? part.periodStart : periodStart,
            periodEnd: part.split ? part.periodEnd : periodEnd,
            totalHT: partHT,
            totalVAT: partVAT,
            totalTTC: partTTC,
            note: lease.tenant?.defaultInvoiceNote ?? null,
            lines: { create: invoiceLines },
          },
        });
        ids.push(invoice.id);
        if (fee && fee.feeTTC > 0) {
          await tx.invoice.update({
            where: { id: invoice.id },
            data: {
              isThirdPartyManaged: true,
              managementFeeHT: fee.feeHT,
              managementFeeVAT: fee.feeVAT,
              managementFeeTTC: fee.feeTTC,
              expectedNetAmount: Math.round((partTTC - fee.feeTTC) * 100) / 100,
            },
          });
        }
      }
      return { ids, totalTTC: sumTTC } as const;
    }, TENANT_LOCK_TX_OPTIONS); // peut attendre la fin d'une fusion de locataires
    if ("error" in outcome) return { success: false, error: outcome.error };
    const createdIds = outcome.ids;
    const totalTTC = outcome.totalTTC;
    const invoice = { id: createdIds[0]! };

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "Invoice",
      entityId: invoice.id,
      details: {
        totalTTC,
        leaseId: lease.id,
        periodMonth: parsed.data.periodMonth,
        generated: true,
        ...(createdIds.length > 1 ? { invoiceIds: createdIds, splitByHolder: true } : {}),
      },
    });

    revalidatePath("/facturation");
    revalidatePath(`/baux/${lease.id}`);
    revalidateSocietyAnalytics(societyId);

    return { success: true, data: { id: invoice.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError)
      return { success: false, error: error.message };
    if (error instanceof ForbiddenError)
      return { success: false, error: error.message };
    if (error instanceof LeaseTenantChangedError)
      return { success: false, error: error.message };
    console.error("[generateInvoiceFromLease]", error);
    return { success: false, error: "Erreur lors de la génération de la facture" };
  }
}

/**
 * Génère les appels de loyers en masse pour tous les baux actifs.
 */
export async function generateBatchInvoices(
  societyId: string,
  input: GenerateBatchInvoicesInput
): Promise<ActionResult<{ created: number; skipped: number; alreadyIssued: number; errors: string[] }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "facturation", permission: "write" });

    const parsed = generateBatchInvoicesSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e: { message: string }) => e.message).join(", "),
      };
    }

    const leases = await prisma.lease.findMany({
      where: {
        societyId,
        status: "EN_COURS",
        ...(parsed.data.leaseIds?.length
          ? { id: { in: parsed.data.leaseIds } }
          : {}),
      },
      select: {
        id: true,
        tenantId: true,
        tenant: { select: { defaultInvoiceNote: true } },
        startDate: true,
        entryDate: true,
        endDate: true,
        exitDate: true,
        status: true,
        paymentFrequency: true,
        billingTerm: true,
        billingAnchorMonth: true,
        billingAnchorDay: true,
        currentRentHT: true,
        vatApplicable: true,
        vatRate: true,
        rentFreeMonths: true,
        progressiveRent: true,
        rentSteps: {
          orderBy: { position: "asc" as const },
          select: { startDate: true, endDate: true, rentHT: true },
        },
        rentRevisions: validatedRevisionsSelect,
        amendments: rentAmendmentsSelect,
        ...rentCallHistorySelect,
        lot: {
          select: {
            number: true,
            building: { select: { name: true } },
          },
        },
      },
    });

    let created = 0;
    let skipped = 0;
    let alreadyIssued = 0;
    const errors: string[] = [];

    // Calcul des périodes par bail (varie selon la fréquence de paiement
    // et l'éventuel anchor contractuel pour ANNUEL).
    const leaseWithPeriods = leases.map((lease) => {
      const anchor =
        lease.billingAnchorMonth != null && lease.billingAnchorDay != null
          ? { month: lease.billingAnchorMonth, day: lease.billingAnchorDay }
          : null;
      return {
        lease,
        ...computePeriodDates(parsed.data.periodMonth, lease.paymentFrequency, anchor),
      };
    });

    // Vérification de doublons en 1 requête groupée (au lieu de N requêtes)
    const periodStarts = leaseWithPeriods.map((l) => l.periodStart.getTime());
    const periodEnds = leaseWithPeriods.map((l) => l.periodEnd.getTime());
    // Appels déjà émis : annulés et neutralisés par avoir total exclus (rent-call-guard.ts).
    const existingInvoices = leaseWithPeriods.length > 0
      ? await prisma.invoice.findMany({
          where: rentCallGuardWhere(
            societyId,
            leaseWithPeriods.map((l) => l.lease.id),
            { from: new Date(Math.min(...periodStarts)), to: new Date(Math.max(...periodEnds)) },
          ),
          select: RENT_CALL_GUARD_SELECT,
        })
      : [];
    // Périodes « facturées ailleurs » : prédicat partagé (A92).
    const existingExclusions = leaseWithPeriods.length > 0
      ? await prisma.invoiceGenerationExclusion.findMany({
          where: invoiceGenerationExclusionWhere(
            societyId,
            leaseWithPeriods.map((l) => l.lease.id),
            { from: new Date(Math.min(...periodStarts)), to: new Date(Math.max(...periodEnds)) },
          ),
          select: INVOICE_GENERATION_EXCLUSION_SELECT,
        })
      : [];

    for (const { lease, periodStart: cyclePeriodStart, periodEnd } of leaseWithPeriods) {
      try {
        // Une part par titulaire de la période facturée (A88). Loyer et
        // provisions proratisés aux jours réellement occupés : mêmes lignes que
        // l'aperçu (buildRentCallLines). Cycle annuel ancré : la 1ʳᵉ facture
        // porte la période réellement louée.
        const batchAnchor =
          lease.billingAnchorMonth != null && lease.billingAnchorDay != null
            ? { month: lease.billingAnchorMonth, day: lease.billingAnchorDay }
            : null;
        const cycle = { leaseId: lease.id, periodStart: cyclePeriodStart, periodEnd };
        const parts = rentCallParts(lease, cyclePeriodStart, periodEnd, !!batchAnchor);
        // Période incluse dans le cycle : couvre aussi la 1ʳᵉ échéance proratisée,
        // dont le début est ramené à la date d'entrée (l'ancienne clé exacte la manquait).
        const pending = parts.filter((part) => !findBlockingRentCallForPart(existingInvoices, cycle, part));
        if (pending.length === 0) {
          skipped++;
          alreadyIssued++;
          continue;
        }
        // Période entièrement hors occupation (sortie programmée passée) : rien à facturer.
        const billable = pending.filter((part) => part.prorated.occupancy.occupiedDays > 0);
        if (billable.length === 0) {
          skipped++;
          continue;
        }

        if (findPeriodExclusion(existingExclusions, { leaseId: lease.id, periodStart: cyclePeriodStart, periodEnd })) {
          skipped++;
          continue;
        }

        const lotLabel = lease.lot
          ? `${lease.lot.building.name} – Lot ${lease.lot.number}`
          : "Lot non précisé";

        const prepared: Array<{ part: RentCallPart; lines: InvoicePreviewLine[] }> = [];
        for (const part of billable) {
          const periodLabel = part.periodStart.toLocaleDateString("fr-FR", {
            month: "long",
            year: "numeric",
          });
          const { lines } = await buildRentCallLines({
            lease, prorated: part.prorated, periodStart: cyclePeriodStart, periodEnd, lotLabel, periodLabel,
          });
          prepared.push({ part, lines });
        }

        // Verrou du bail (A516, décision du 16/12/2026) et nouvelle lecture sous
        // ce verrou : la lecture groupée ci-dessus ne sert qu'à écarter vite les
        // baux déjà appelés.
        const inserted = await prisma.$transaction(async (tx) => {
          await lockLeaseRentCalls(tx, lease.id);
          // Bail FOR SHARE, titulaire relu (fusion en cours attendue, puis refus).
          await shareLockLeaseHolder(tx, lease.id, lease.tenantId);
          const fresh = await tx.invoice.findMany({
            where: rentCallGuardWhere(societyId, lease.id, { from: cyclePeriodStart, to: periodEnd }),
            select: RENT_CALL_GUARD_SELECT,
          });
          let count = 0;
          for (const { part, lines: invoiceLines } of prepared) {
            if (findBlockingRentCallForPart(fresh ?? [], cycle, part)) continue;
            const { totalHT, totalVAT, totalTTC } = invoiceTotalsFromLines(invoiceLines);
            await tx.invoice.create({
              data: {
                societyId,
                tenantId: part.tenantId,
                leaseId: lease.id,
                invoiceType: "APPEL_LOYER",
                status: "BROUILLON",
                issueDate: new Date(),
                // Règle unique avec la tâche quotidienne (décision du 16/12/2026).
                dueDate: rentCallDueDate(part, lease.billingTerm),
                periodStart: part.periodStart,
                periodEnd: part.periodEnd,
                totalHT,
                totalVAT,
                totalTTC,
                note: lease.tenant?.defaultInvoiceNote ?? null,
                lines: { create: invoiceLines },
              },
            });
            count++;
          }
          return count;
        }, TENANT_LOCK_TX_OPTIONS); // peut attendre la fin d'une fusion de locataires
        if (inserted === 0) {
          skipped++;
          alreadyIssued++;
          continue;
        }
        created += inserted;
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Erreur inconnue";
        errors.push(`Bail ${lease.id} : ${msg}`);
      }
    }

    if (created > 0) {
      await createAuditLog({
        societyId,
        userId: context.userId,
        action: "CREATE",
        entity: "Invoice",
        entityId: societyId,
        details: {
          batch: true,
          periodMonth: parsed.data.periodMonth,
          created,
          skipped,
          alreadyIssued,
        },
      });
      revalidatePath("/facturation");
      revalidateSocietyAnalytics(societyId);
    }

    return { success: true, data: { created, skipped, alreadyIssued, errors } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError)
      return { success: false, error: error.message };
    if (error instanceof ForbiddenError)
      return { success: false, error: error.message };
    console.error("[generateBatchInvoices]", error);
    return { success: false, error: "Erreur lors de la génération en masse" };
  }
}

export async function excludeInvoiceGenerationPeriod(
  societyId: string,
  input: z.infer<typeof invoiceGenerationExclusionSchema>
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "facturation", permission: "write" });

    const parsed = invoiceGenerationExclusionSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e: { message: string }) => e.message).join(", "),
      };
    }

    const lease = await prisma.lease.findFirst({
      where: {
        id: parsed.data.leaseId,
        societyId,
        status: "EN_COURS",
      },
      select: {
        id: true,
        paymentFrequency: true,
      },
    });
    if (!lease) return { success: false, error: "Bail actif introuvable" };

    const { periodStart, periodEnd } = computePeriodDates(
      parsed.data.periodMonth,
      lease.paymentFrequency
    );
    const reason = parsed.data.reason?.trim() || "Facturé dans un autre logiciel";

    const exclusion = await prisma.invoiceGenerationExclusion.upsert({
      where: {
        societyId_leaseId_periodStart_periodEnd: {
          societyId,
          leaseId: lease.id,
          periodStart,
          periodEnd,
        },
      },
      update: {
        reason,
        createdBy: context.userId,
      },
      create: {
        societyId,
        leaseId: lease.id,
        periodStart,
        periodEnd,
        reason,
        createdBy: context.userId,
      },
      select: { id: true },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "InvoiceGenerationExclusion",
      entityId: exclusion.id,
      details: {
        leaseId: lease.id,
        periodMonth: parsed.data.periodMonth,
        periodStart,
        periodEnd,
        reason,
      },
    });

    revalidatePath("/dashboard");
    revalidatePath("/facturation");
    revalidatePath("/facturation/generer");
    revalidateSocietyAnalytics(societyId);

    return { success: true, data: { id: exclusion.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError)
      return { success: false, error: error.message };
    if (error instanceof ForbiddenError)
      return { success: false, error: error.message };
    console.error("[excludeInvoiceGenerationPeriod]", error);
    return { success: false, error: "Erreur lors de l'exclusion de la période" };
  }
}

export async function cancelInvoiceGenerationExclusion(
  societyId: string,
  input: z.infer<typeof cancelInvoiceGenerationExclusionSchema>
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "facturation", permission: "write" });

    const parsed = cancelInvoiceGenerationExclusionSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e: { message: string }) => e.message).join(", "),
      };
    }

    const exclusion = await prisma.invoiceGenerationExclusion.findFirst({
      where: {
        id: parsed.data.exclusionId,
        societyId,
      },
      select: {
        id: true,
        leaseId: true,
        periodStart: true,
        periodEnd: true,
        reason: true,
      },
    });
    if (!exclusion) return { success: false, error: "Exclusion introuvable" };

    await prisma.invoiceGenerationExclusion.delete({
      where: { id: exclusion.id },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "DELETE",
      entity: "InvoiceGenerationExclusion",
      entityId: exclusion.id,
      details: {
        leaseId: exclusion.leaseId,
        periodStart: exclusion.periodStart,
        periodEnd: exclusion.periodEnd,
        reason: exclusion.reason,
      },
    });

    revalidatePath("/dashboard");
    revalidatePath("/facturation");
    revalidatePath("/facturation/generer");
    revalidateSocietyAnalytics(societyId);

    return { success: true, data: { id: exclusion.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError)
      return { success: false, error: error.message };
    if (error instanceof ForbiddenError)
      return { success: false, error: error.message };
    console.error("[cancelInvoiceGenerationExclusion]", error);
    return { success: false, error: "Erreur lors de la réactivation de la période" };
  }
}

/**
 * Actualise un brouillon d'appel de loyer avec les paramètres actuels du bail.
 * Supprime et recrée les lignes ; met à jour les totaux.
 */
export async function refreshDraftInvoice(
  societyId: string,
  invoiceId: string,
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "facturation", permission: "write" });

    const invoice = await prisma.invoice.findFirst({
      where: { id: invoiceId, societyId },
      select: {
        id: true,
        status: true,
        invoiceType: true,
        leaseId: true,
        periodStart: true,
        periodEnd: true,
      },
    });
    if (!invoice) return { success: false, error: "Facture introuvable" };
    if (invoice.status !== "BROUILLON") return { success: false, error: "Seuls les brouillons peuvent être actualisés" };
    if (invoice.invoiceType !== "APPEL_LOYER") return { success: false, error: "Seuls les appels de loyer peuvent être actualisés" };
    if (!invoice.leaseId) return { success: false, error: "Ce brouillon n'est pas associé à un bail" };
    if (!invoice.periodStart) return { success: false, error: "Période de facturation manquante" };

    const draft = await computeRentInvoiceDraft(societyId, invoice.leaseId, new Date(invoice.periodStart));
    if (!draft) return { success: false, error: "Bail introuvable" };
    const { lease, issueDate, dueDate, periodEnd, invoiceLines, totalHT, totalVAT, totalTTC, managementFeeData } = draft;

    await prisma.invoice.update({
      where: { id: invoiceId },
      data: {
        // Titulaire de la période facturée (A88) : un brouillon généré avant
        // l'enregistrement d'un transfert passe au bon titulaire.
        tenantId: lease.tenantId,
        issueDate,
        dueDate,
        periodEnd,
        totalHT,
        totalVAT,
        totalTTC,
        ...managementFeeData,
        lines: { deleteMany: {}, create: invoiceLines },
      },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Invoice",
      entityId: invoiceId,
      details: { refreshed: true, totalTTC, leaseId: lease.id },
    });

    revalidatePath("/facturation");
    revalidatePath(`/facturation/${invoiceId}`);
    revalidatePath(`/baux/${lease.id}`);
    revalidateSocietyAnalytics(societyId);

    return { success: true, data: { id: invoiceId } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[refreshDraftInvoice]", error);
    return { success: false, error: "Erreur lors de l'actualisation du brouillon" };
  }
}

const createCreditNotesBatchSchema = z.object({
  invoiceIds: z.array(z.string().cuid()).min(1, "Aucune facture sélectionnée").max(200, "200 factures au plus par lot"),
  dueDate: z.string().min(1, "La date d'échéance est requise"),
  reason: z.string().optional().nullable(),
});

/**
 * Émet par lot un avoir annulant intégralement chaque facture sélectionnée dans le registre. Mêmes règles que
 * l'avoir unitaire (createCreditNote) : jamais sur un avoir, un seul avoir par facture, lignes reprises en montants
 * inversés, avoir créé en BROUILLON (à valider ensuite). Chaque facture est traitée isolément : un refus n'arrête pas
 * le lot ; le bilan indique les avoirs créés et les factures écartées avec leur motif.
 */
export async function createCreditNotesBatch(
  societyId: string,
  input: { invoiceIds: string[]; dueDate: string; reason?: string | null }
): Promise<ActionResult<{ crees: { id: string; pour: string | null }[]; ecartees: { invoiceNumber: string | null; motif: string }[] }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "facturation", permission: "write" });
    const parsed = createCreditNotesBatchSchema.safeParse(input);
    if (!parsed.success) {
      return { success: false, error: parsed.error.errors.map((e: { message: string }) => e.message).join(", ") };
    }
    const ids = [...new Set(parsed.data.invoiceIds)];
    const originals = await prisma.invoice.findMany({
      where: { id: { in: ids }, societyId },
      include: { lines: true, creditNotes: { select: { invoiceNumber: true }, take: 1 } },
      orderBy: { invoiceNumber: "asc" },
    });
    const crees: { id: string; pour: string | null }[] = [];
    const ecartees: { invoiceNumber: string | null; motif: string }[] = [];
    // Factures d'une autre société ou introuvables : écartées sans révéler leur existence.
    const trouvees = new Set(originals.map((o) => o.id));
    for (const id of ids) if (!trouvees.has(id)) ecartees.push({ invoiceNumber: null, motif: "Facture introuvable" });

    for (const original of originals) {
      if (original.invoiceType === "AVOIR") { ecartees.push({ invoiceNumber: original.invoiceNumber, motif: "C’est déjà un avoir" }); continue; }
      if (original.status === "BROUILLON") { ecartees.push({ invoiceNumber: original.invoiceNumber, motif: "Facture en brouillon : à supprimer plutôt qu’à annuler par avoir" }); continue; }
      if (original.status === "ANNULEE") { ecartees.push({ invoiceNumber: original.invoiceNumber, motif: "Facture déjà annulée" }); continue; }
      if (original.creditNotes.length) { ecartees.push({ invoiceNumber: original.invoiceNumber, motif: `Avoir déjà émis (${original.creditNotes[0]!.invoiceNumber ?? "brouillon"})` }); continue; }
      // L'avoir inverse les montants : sur une facture de total nul ou négatif, il serait positif.
      if (creditNoteSignError(-original.totalTTC)) { ecartees.push({ invoiceNumber: original.invoiceNumber, motif: "Facture de montant nul ou négatif : l'avoir serait positif" }); continue; }
      try {
        const creditNote = await prisma.$transaction(async (tx) => {
          // Contrôle repris dans la transaction : un avoir créé entre-temps (autre onglet, autre utilisateur) bloque.
          const deja = await tx.invoice.findFirst({ where: { creditNoteForId: original.id }, select: { invoiceNumber: true } });
          if (deja) throw new Error(`Avoir déjà émis (${deja.invoiceNumber ?? "brouillon"})`);
          // Lignes inversées, arrondies au centime (règle unique A287) ; totaux = somme des lignes.
          const mirrored = roundInvoiceLines(original.lines.map((l) => ({
            label: l.label, quantity: l.quantity, unitPrice: -l.unitPrice, vatRate: l.vatRate,
            totalHT: -l.totalHT, totalVAT: -l.totalVAT, totalTTC: -l.totalTTC,
          })));
          // Pas de numéro au brouillon : il est attribué à la validation (séquence continue, sans trou).
          return tx.invoice.create({
            data: {
              societyId,
              tenantId: original.tenantId,
              leaseId: original.leaseId,
              creditNoteForId: original.id,
              invoiceType: "AVOIR",
              status: "BROUILLON",
              issueDate: new Date(),
              dueDate: new Date(parsed.data.dueDate),
              periodStart: original.periodStart,
              periodEnd: original.periodEnd,
              ...(original.lines.length > 0
                ? mirrored.totals
                : { totalHT: -original.totalHT, totalVAT: -original.totalVAT, totalTTC: -original.totalTTC }),
              lines: { create: mirrored.lines },
            },
          });
        });
        await createAuditLog({
          societyId, userId: context.userId, action: "CREATE", entity: "Invoice", entityId: creditNote.id,
          details: { creditNoteFor: original.invoiceNumber, reason: parsed.data.reason, lot: true },
        });
        crees.push({ id: creditNote.id, pour: original.invoiceNumber });
      } catch (e) {
        ecartees.push({ invoiceNumber: original.invoiceNumber, motif: e instanceof Error && e.message.startsWith("Avoir déjà") ? e.message : "Erreur lors de l’émission de l’avoir" });
        if (!(e instanceof Error && e.message.startsWith("Avoir déjà"))) console.error("[createCreditNotesBatch]", original.id, e);
      }
    }
    revalidatePath("/facturation");
    revalidateSocietyAnalytics(societyId);
    return { success: true, data: { crees, ecartees } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[createCreditNotesBatch]", error);
    return { success: false, error: "Erreur lors de l'émission des avoirs" };
  }
}

/**
 * Émet un avoir annulant intégralement une facture d'origine.
 */
export async function createCreditNote(
  societyId: string,
  input: CreateCreditNoteInput
): Promise<ActionResult<{ id: string; invoiceNumber: string | null; avertissement?: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "facturation", permission: "write" });

    const parsed = createCreditNoteSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e: { message: string }) => e.message).join(", "),
      };
    }

    const original = await prisma.invoice.findFirst({
      where: { id: parsed.data.originalInvoiceId, societyId },
      include: {
        lines: true,
        payments: { select: { amount: true } },
        creditNotes: { where: { status: { notIn: ["BROUILLON", "ANNULEE"] } }, select: { totalTTC: true, status: true, invoiceType: true } },
      },
    });
    if (!original) return { success: false, error: "Facture originale introuvable" };
    if (original.invoiceType === "AVOIR")
      return { success: false, error: "Impossible d'émettre un avoir sur un avoir" };
    // Un brouillon n'est ni numéroté ni comptabilisé : il se supprime, il ne
    // s'annule pas par avoir ; une facture annulée n'a plus rien à neutraliser
    // (mêmes règles que l'avoir par lot — anomalie B14).
    if (original.status === "BROUILLON")
      return { success: false, error: "Facture en brouillon : à supprimer plutôt qu'à annuler par avoir" };
    if (original.status === "ANNULEE")
      return { success: false, error: "Facture déjà annulée : aucun avoir à émettre" };
    // L'avoir inverse les montants de la facture : il doit être négatif (src/lib/credit-note-guards.ts).
    if (creditNoteSignError(-original.totalTTC))
      return { success: false, error: "Facture de montant nul ou négatif : l'avoir qui l'annulerait serait positif, ce qui est refusé" };

    const existingCreditNote = await prisma.invoice.findFirst({
      where: { creditNoteForId: original.id },
    });
    if (existingCreditNote) {
      return {
        success: false,
        error: `Un avoir existe déjà pour cette facture (${existingCreditNote.invoiceNumber ?? "brouillon"})`,
      };
    }

    // Lignes inversées, arrondies au centime (règle unique A287) ; totaux = somme des lignes.
    const { lines: creditNoteLines, totals: creditNoteTotals } = roundInvoiceLines(original.lines.map((l) => ({
      label: l.label,
      quantity: l.quantity,
      unitPrice: -l.unitPrice,
      vatRate: l.vatRate,
      totalHT: -l.totalHT,
      totalVAT: -l.totalVAT,
      totalTTC: -l.totalTTC,
    })));

    // Brouillon sans numéro : le numéro d'avoir est attribué à la validation. En numéroter le
    // brouillon consommait un numéro, puis la validation en prenait un second : la séquence avait un trou.
    const creditNote = await prisma.$transaction(async (tx) => {
      return tx.invoice.create({
        data: {
          societyId,
          tenantId: original.tenantId,
          leaseId: original.leaseId,
          creditNoteForId: original.id,
          invoiceType: "AVOIR",
          status: "BROUILLON",
          issueDate: new Date(),
          dueDate: new Date(parsed.data.dueDate),
          periodStart: original.periodStart,
          periodEnd: original.periodEnd,
          ...(original.lines.length > 0
            ? creditNoteTotals
            : { totalHT: -original.totalHT, totalVAT: -original.totalVAT, totalTTC: -original.totalTTC }),
          lines: { create: creditNoteLines },
        },
      });
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "Invoice",
      entityId: creditNote.id,
      details: {
        invoiceNumber: creditNote.invoiceNumber,
        creditNoteFor: original.invoiceNumber,
        reason: parsed.data.reason,
      },
    });

    revalidatePath("/facturation");
    revalidatePath(`/facturation/${original.id}`);
    revalidateSocietyAnalytics(societyId);

    // Avertissement : facture déjà réglée en tout ou partie — le surplus restera un crédit
    // du locataire ; la validation de l'avoir demandera une confirmation explicite.
    const surplus = computeCreditNoteSurplus(-original.totalTTC, original);
    const avertissement = hasCreditNoteSurplus(surplus) ? creditNoteSurplusMessage(surplus, original.invoiceNumber) : undefined;

    return { success: true, data: { id: creditNote.id, invoiceNumber: creditNote.invoiceNumber, ...(avertissement ? { avertissement } : {}) } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError)
      return { success: false, error: error.message };
    if (error instanceof ForbiddenError)
      return { success: false, error: error.message };
    console.error("[createCreditNote]", error);
    return { success: false, error: "Erreur lors de l'émission de l'avoir" };
  }
}
