"use server";

import { getSubleaseLatePenaltyCutover } from "@/lib/sublease-penalty-cutover";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/permissions";
import { createAuditLog } from "@/lib/audit";
import type { ActionResult } from "@/actions/society";
import {
  getOptionalSocietyActionContext,
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import {
  addDepositRetentionSchema,
  recordDepositRefundSchema,
  recordLeaseExitSchema,
  recordLeaseNoticeSchema,
  type AddDepositRetentionInput,
  type RecordDepositRefundInput,
  type RecordLeaseExitInput,
  type RecordLeaseNoticeInput,
} from "@/validations/lease-exit";
import {
  computeDepositRefundDueDate,
  hasDepositRefundDeadline,
  SUBLEASE_DEPOSIT_REFUND_TEXT,
  computeDepositSettlement,
  computeNotice,
  EXIT_EVENT_TITLE,
  REDUCED_NOTICE_REASONS,
  type FinalStatement,
  type NoticeGivenBy,
} from "@/lib/lease-exit";
import { toUtcDay } from "@/lib/lease-exit-prorata";
import { computeExitInvoice, type ExitInvoicePart } from "@/lib/lease-exit-invoice";
import { applyLeaseTermination, isScheduledExit } from "@/lib/lease-exit-finalize";
import { RENT_CALL_GUARD_SELECT } from "@/lib/rent-call-guard";
import { findBlockingRentCallForPart } from "@/actions/invoice-shared";
import {
  findPeriodExclusion,
  INVOICE_GENERATION_EXCLUSION_SELECT,
  invoiceGenerationExclusionWhere,
} from "@/lib/invoice-generation-exclusion";
import { tenantHistoriesSelect } from "@/lib/lease-state-at";
import { toParisDayKey } from "@/lib/paris-date";
import { getLeaseTermStatus, naturalPersonLessorOf } from "@/lib/lease-term";
import { monthlyRentFromPeriodRent } from "@/validations/lease-legal";
import { rentAmendmentsSelect, validatedRevisionsSelect } from "@/lib/rent-period";
import { computeTenantBalances } from "@/lib/tenant-balances";
import { revalidateSocietyAnalytics } from "@/lib/revalidate-analytics";
import { legalEventResolutionFields } from "@/lib/legal-event-status";
import { emitLeasesTerminated } from "@/lib/webhooks/business-events";

function fmt(date: Date): string {
  return date.toLocaleDateString("fr-FR", { timeZone: "UTC" });
}

function handleError(error: unknown, scope: string, fallback: string): { success: false; error: string } {
  if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifié" };
  if (error instanceof ForbiddenError) return { success: false, error: error.message };
  console.error(`[${scope}]`, error);
  return { success: false, error: fallback };
}

function revalidateLease(societyId: string, leaseId: string, tenantId?: string) {
  revalidatePath("/baux");
  revalidatePath(`/baux/${leaseId}`);
  revalidateSocietyAnalytics(societyId);
  if (tenantId) revalidatePath(`/locataires/${tenantId}`);
}

// ─── Congé (préavis) ────────────────────────────────────────────────────────

export async function recordLeaseNotice(
  societyId: string,
  input: RecordLeaseNoticeInput,
): Promise<ActionResult<{ eventId: string; exitDate: string | null; warnings: string[] }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "baux", permission: "write" });
    const parsed = recordLeaseNoticeSchema.safeParse(input);
    if (!parsed.success) return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };
    const data = parsed.data;

    const lease = await prisma.lease.findFirst({
      where: { id: data.leaseId, societyId, deletedAt: null },
      select: {
        id: true, tenantId: true, leaseType: true, status: true, startDate: true,
        endDate: true, durationMonths: true, exitDate: true, isFurnished: true,
        society: { select: { naturalPersonLessor: true } },
      },
    });
    if (!lease) return { success: false, error: "Bail introuvable" };
    if (lease.status === "RESILIE") return { success: false, error: "Ce bail est déjà résilié" };

    const term = getLeaseTermStatus({ ...lease, naturalPersonLessor: naturalPersonLessorOf(lease) });
    const notice = computeNotice({
      leaseType: lease.leaseType,
      givenBy: data.givenBy as NoticeGivenBy,
      noticeDate: new Date(data.noticeDate),
      reducedNotice: data.reducedNotice,
      leaseStartDate: lease.startDate,
      currentTermEnd: term.currentTermEnd,
      // Colocation meublée : art. 25-8 (relecture R15) ; sous-location : contrat (art. 8).
      isFurnished: lease.isFurnished,
    });
    if (notice.rule.months === null) {
      return { success: false, error: notice.rule.note ?? "Congé impossible pour ce type de bail" };
    }

    const by = data.givenBy === "LOCATAIRE" ? "le locataire" : "le bailleur";
    const reducedLabel =
      data.reducedNotice && data.reducedReason ? ` — préavis réduit : ${REDUCED_NOTICE_REASONS[data.reducedReason]}` : "";
    const description = [
      `Congé donné par ${by}, reçu le ${fmt(new Date(data.noticeDate))}.`,
      // Sous-location (art. 8) : aucun délai légal, préavis selon le contrat.
      notice.rule.contractual
        ? `Préavis : ${notice.rule.basis}.`
        : `Préavis de ${notice.rule.months} mois (${notice.rule.basis})${reducedLabel}.`,
      notice.exitDate ? `Sortie prévue le ${fmt(notice.exitDate)}.` : null,
      ...notice.warnings,
      data.comment || null,
    ]
      .filter(Boolean)
      .join("\n");

    const event = await prisma.legalEvent.create({
      data: {
        societyId,
        leaseId: lease.id,
        type: "CONGE",
        title: `Congé donné par ${by}`,
        description,
        eventDate: new Date(data.noticeDate),
        dueDate: notice.exitDate,
        status: "EN_COURS",
      },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "LegalEvent",
      entityId: event.id,
      details: {
        action: "LEASE_NOTICE",
        leaseId: lease.id,
        givenBy: data.givenBy,
        noticeDate: data.noticeDate,
        // Sous-location (art. 8) : délais du contrat, aucun préavis calculé.
        noticeMonths: notice.rule.contractual ? null : notice.rule.months,
        contractual: notice.rule.contractual === true,
        exitDate: notice.exitDate?.toISOString() ?? null,
      },
    });

    revalidateLease(societyId, lease.id, lease.tenantId);
    return {
      success: true,
      data: { eventId: event.id, exitDate: notice.exitDate?.toISOString() ?? null, warnings: notice.warnings },
    };
  } catch (error) {
    return handleError(error, "recordLeaseNotice", "Erreur lors de l'enregistrement du congé");
  }
}

// ─── Sortie effective ───────────────────────────────────────────────────────

/**
 * Brouillon de la période de sortie validé (ou supprimé) par une autre session
 * entre la préparation et l'écriture (A276) : la sortie est abandonnée, la
 * transaction annulée, rien n'est écrit.
 */
class ExitDraftConflictError extends Error {
  constructor() {
    super(
      "Un brouillon d'appel de loyer de la période de sortie vient d'être validé ou modifié par ailleurs : " +
        "la sortie n'a pas été enregistrée et rien n'a été modifié. Rechargez la page puis recommencez " +
        "(une facture validée se corrige par un avoir).",
    );
    this.name = "ExitDraftConflictError";
  }
}

const exitLeaseSelect = {
  id: true, tenantId: true, leaseType: true, status: true, startDate: true, entryDate: true,
  endDate: true, exitDate: true,
  currentRentHT: true, progressiveRent: true, rentFreeMonths: true,
  paymentFrequency: true, billingAnchorMonth: true, billingAnchorDay: true,
  vatApplicable: true, vatRate: true,
  lot: { select: { number: true, building: { select: { name: true } } } },
  leaseLots: { select: { lotId: true } },
  chargeProvisions: {
    where: { isActive: true },
    select: { label: true, monthlyAmount: true, vatRate: true, startDate: true, endDate: true },
  },
  rentSteps: { select: { startDate: true, endDate: true, rentHT: true } },
  rentRevisions: validatedRevisionsSelect,
  amendments: rentAmendmentsSelect,
  // Titulaires successifs : la dernière échéance est découpée par titulaire (A275).
  tenantHistories: tenantHistoriesSelect,
} as const;

function eurHT(value: number): string {
  return `${value.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} € HT`;
}

export type LeaseExitPreview = {
  scheduled: boolean;
  periodStart: string;
  periodEnd: string;
  occupiedDays: number;
  totalDays: number;
  paidDays: number;
  rentHT: number;
  chargesHT: number;
  totalHT: number;
  /** Dernière période (ou part de chaque titulaire) marquée « facturée ailleurs » (A92) : aucune facture de sortie. */
  excluded: boolean;
};

/** Parts de la dernière échéance couvertes par une période « facturée ailleurs » (A92, règle du cron). */
async function excludedExitParts(
  societyId: string,
  leaseId: string,
  exit: { cyclePeriodStart: Date; periodEnd: Date; parts: ExitInvoicePart[] },
): Promise<Set<ExitInvoicePart>> {
  const exclusions = (await prisma.invoiceGenerationExclusion.findMany({
    where: invoiceGenerationExclusionWhere(societyId, leaseId, { from: exit.cyclePeriodStart, to: exit.periodEnd }),
    select: INVOICE_GENERATION_EXCLUSION_SELECT,
  })) ?? [];
  const excluded = new Set<ExitInvoicePart>();
  for (const part of exit.parts) {
    if (findPeriodExclusion(exclusions, { leaseId, periodStart: part.periodStart, periodEnd: part.periodEnd })) {
      excluded.add(part);
    }
  }
  return excluded;
}

/**
 * Aperçu de la dernière échéance pour la fenêtre de sortie : même calcul que
 * la facture de sortie (moteur habituel, src/lib/lease-exit-invoice.ts).
 */
export async function previewLeaseExit(
  societyId: string,
  leaseId: string,
  exitDateIso: string,
): Promise<LeaseExitPreview | null> {
  try {
    const context = await getOptionalSocietyActionContext(societyId, { module: "baux", permission: "read" });
    if (!context) return null;
    const exitDate = toUtcDay(new Date(exitDateIso));
    if (Number.isNaN(exitDate.getTime())) return null;
    const lease = await prisma.lease.findFirst({
      where: { id: leaseId, societyId, deletedAt: null },
      select: exitLeaseSelect,
    });
    if (!lease) return null;
    const exit = await computeExitInvoice(lease, exitDate);
    const excluded = await excludedExitParts(societyId, lease.id, exit);
    return {
      excluded: exit.parts.length > 0 && excluded.size === exit.parts.length,
      scheduled: isScheduledExit(exitDate),
      periodStart: exit.cyclePeriodStart.toISOString(),
      periodEnd: exit.periodEnd.toISOString(),
      occupiedDays: exit.prorated.occupancy.occupiedDays,
      totalDays: exit.prorated.occupancy.totalDays,
      paidDays: exit.prorated.paidDays,
      rentHT: exit.rentHT,
      chargesHT: exit.chargesHT,
      totalHT: exit.totalHT,
    };
  } catch (error) {
    console.error("[previewLeaseExit]", error);
    return null;
  }
}

/**
 * Sortie du locataire.
 *
 * - Sortie datée d'aujourd'hui ou d'un jour passé : résiliation immédiate
 *   (bail « Résilié », lots libérés).
 * - Sortie datée dans le futur (A77) : sortie PROGRAMMÉE. Le bail reste « En
 *   cours » avec sa date de sortie, le lot reste occupé, la génération
 *   continue ; la tâche quotidienne des baux résilie le jour de la sortie.
 *
 * Dernière échéance (A74 à A76, A78) : calculée par le moteur habituel. Un
 * brouillon de la période est mis à jour au prorata, un brouillon d'une
 * période postérieure à la sortie est supprimé ; seule une facture
 * définitive (émise) conduit à proposer un avoir.
 */
export async function recordLeaseExit(
  societyId: string,
  input: RecordLeaseExitInput,
): Promise<ActionResult<{
  finalInvoiceId: string | null;
  /** Une facture par titulaire de la dernière période (A275). */
  finalInvoiceIds: string[];
  /** Null pour une sous-location (aucun délai légal de restitution, art. 8). */
  depositRefundDueDate: string | null;
  scheduled: boolean;
  warnings: string[];
}>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "baux", permission: "write" });
    const parsed = recordLeaseExitSchema.safeParse(input);
    if (!parsed.success) return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };
    const data = parsed.data;
    const exitDate = toUtcDay(new Date(data.exitDate));

    const lease = await prisma.lease.findFirst({
      where: { id: data.leaseId, societyId, deletedAt: null },
      select: exitLeaseSelect,
    });
    if (!lease) return { success: false, error: "Bail introuvable" };
    if (lease.status === "RESILIE") return { success: false, error: "Ce bail est déjà résilié" };
    if (lease.exitDate) {
      return { success: false, error: `Une sortie est déjà enregistrée au ${fmt(lease.exitDate)}` };
    }
    if (exitDate.getTime() < toUtcDay(lease.startDate).getTime()) {
      return { success: false, error: "La date de sortie ne peut pas précéder le début du bail" };
    }

    const scheduled = isScheduledExit(exitDate);
    const warnings: string[] = [];
    // Sous-location (décision du 17/12/2026, « Plus d'échéance ») : aucune date limite de restitution.
    const refundDeadline = hasDepositRefundDeadline(lease.leaseType);
    const depositRefundDueDate = refundDeadline ? computeDepositRefundDueDate(exitDate, data.inventoryConforms) : null;
    const today = toUtcDay(new Date(`${toParisDayKey(new Date())}T00:00:00.000Z`));

    // Dernière échéance : moteur habituel, bail borné à la date de sortie,
    // découpée par titulaire comme la facturation ordinaire (A275).
    const exit = await computeExitInvoice(lease, exitDate);
    const exitInvoiceData = (part: ExitInvoicePart) => ({
      totalHT: part.totalHT,
      totalVAT: part.totalVAT,
      totalTTC: part.totalTTC,
      note: part.split
        ? `Dernière échéance au prorata jusqu'au ${fmt(exitDate)}, date de sortie du locataire — part du titulaire du ${fmt(part.periodStart)} au ${fmt(part.periodEnd)} (changement de titulaire dans la période).`
        : `Dernière échéance au prorata jusqu'au ${fmt(exitDate)}, date de sortie du locataire.`,
    });

    // Appels de loyer de la période de sortie et des périodes suivantes
    // (lecture préparatoire : chaque écriture est reconditionnée au statut
    // BROUILLON dans la transaction, A276).
    const rentCalls = (await prisma.invoice.findMany({
      where: {
        societyId,
        leaseId: lease.id,
        invoiceType: "APPEL_LOYER",
        status: { not: "ANNULEE" },
        periodEnd: { gte: exit.cyclePeriodStart },
      },
      select: { ...RENT_CALL_GUARD_SELECT, totalHT: true, tenantId: true },
    })) ?? [];
    type RentCallRow = (typeof rentCalls)[number];
    const inExitPeriod = (inv: { periodStart: Date | string | null }) =>
      inv.periodStart != null && new Date(inv.periodStart).getTime() <= exit.periodEnd.getTime();
    const overlapsPart = (inv: RentCallRow, part: ExitInvoicePart) =>
      inv.periodStart != null && inv.periodEnd != null &&
      new Date(inv.periodStart).getTime() <= part.periodEnd.getTime() &&
      new Date(inv.periodEnd).getTime() >= part.periodStart.getTime();
    const cycle = { periodStart: exit.cyclePeriodStart, periodEnd: exit.periodEnd };
    // A78 : un brouillon n'est pas une facture émise.
    const emittedCalls = rentCalls.filter((inv) => inv.status !== "BROUILLON");
    const drafts = rentCalls.filter((inv) => inv.status === "BROUILLON");

    // Une part par titulaire : déjà facturée (avoir à émettre), brouillon
    // existant à mettre à jour (de préférence celui du même titulaire), ou
    // facture à créer. Un brouillon ne sert qu'à une part : une relance ne
    // crée aucun doublon.
    // Période « facturée ailleurs » (A92) : même prédicat que la tâche
    // quotidienne et la génération manuelle, appliqué à chaque part avant tout
    // calcul ou écriture. Une exclusion ne vaut que si elle couvre la période
    // (ou la part du titulaire) en entier, comme dans le cron : aucune facture
    // créée ni brouillon repris pour cette part ; un brouillon de cette
    // période devient un doublon et est supprimé.
    const excludedParts = await excludedExitParts(societyId, lease.id, exit);
    const claimed = new Set<string>();
    const plans = exit.parts.map((part) => {
      const emitted = findBlockingRentCallForPart(emittedCalls, cycle, part);
      if (emitted) return { part, emitted, draft: null as RentCallRow | null };
      if (excludedParts.has(part)) return { part, emitted: null as RentCallRow | null, draft: null as RentCallRow | null };
      const candidates = drafts.filter((inv) => !claimed.has(inv.id) && inExitPeriod(inv) && overlapsPart(inv, part));
      const draft = candidates.find((inv) => inv.tenantId === part.tenantId) ?? candidates[0] ?? null;
      if (draft) claimed.add(draft.id);
      return { part, emitted: null as RentCallRow | null, draft };
    });
    // Brouillons non repris : période postérieure à la sortie, ou doublon
    // d'une période de sortie déjà facturée ou déjà reprise par une part.
    const draftsToDelete = drafts.filter((inv) => !claimed.has(inv.id));
    const laterEmitted = rentCalls.filter(
      (inv) => inv.status !== "BROUILLON" && inv.periodStart && new Date(inv.periodStart).getTime() > exit.periodEnd.getTime(),
    );

    const emittedById = new Map<string, { invoice: RentCallRow; occupiedHT: number }>();
    for (const plan of plans) {
      if (!plan.emitted) continue;
      const entry = emittedById.get(plan.emitted.id) ?? { invoice: plan.emitted, occupiedHT: 0 };
      entry.occupiedHT += plan.part.totalHT;
      emittedById.set(plan.emitted.id, entry);
    }
    for (const { invoice: emitted, occupiedHT } of emittedById.values()) {
      const notOccupiedHT = Math.max(0, Math.round((emitted.totalHT - occupiedHT) * 100) / 100);
      warnings.push(
        `La période du ${fmt(exit.cyclePeriodStart)} au ${fmt(exit.periodEnd)} est déjà facturée${
          emitted.invoiceNumber ? ` (facture ${emitted.invoiceNumber})` : ""
        } : aucune facture de sortie créée${exit.parts.length > 1 ? " pour ce titulaire" : ""}. Émettez un avoir d'environ ${eurHT(notOccupiedHT)} pour les jours postérieurs à la sortie.`,
      );
    }
    for (const plan of plans) {
      if (plan.emitted || !excludedParts.has(plan.part)) continue;
      warnings.push(
        `La période du ${fmt(plan.part.periodStart)} au ${fmt(plan.part.periodEnd)} est marquée « facturée ailleurs » : aucune facture de sortie créée${
          exit.parts.length > 1 ? " pour ce titulaire" : ""
        }.`,
      );
    }
    for (const inv of laterEmitted) {
      warnings.push(
        `La facture ${inv.invoiceNumber ?? "sans numéro"} porte sur une période postérieure à la sortie : émettez un avoir total.`,
      );
    }

    // Création : sortie immédiate, ou sortie programmée dont la période a déjà
    // commencé (sinon la tâche quotidienne des brouillons la facturera au
    // prorata le moment venu).
    const mayCreate =
      data.createFinalInvoice && (!scheduled || exit.cyclePeriodStart.getTime() <= today.getTime());
    const finalInvoices: Array<Parameters<typeof prisma.invoice.create>[0]["data"]> = mayCreate
      ? plans
          .filter((plan) => !plan.emitted && !plan.draft && !excludedParts.has(plan.part) && plan.part.lines.length > 0)
          .map(({ part }) => ({
            societyId,
            tenantId: part.tenantId,
            leaseId: lease.id,
            invoiceType: "APPEL_LOYER" as const,
            status: "BROUILLON" as const,
            issueDate: today,
            dueDate: exitDate.getTime() > today.getTime() ? exitDate : today,
            periodStart: part.periodStart,
            periodEnd: part.periodEnd,
            ...exitInvoiceData(part),
            lines: { create: part.lines },
          }))
      : [];
    const draftsToUpdate = plans.filter((plan) => plan.draft);

    const lotIds = lease.leaseLots.map((ll) => ll.lotId);
    const created = await prisma.$transaction(async (tx) => {
      if (scheduled) {
        const updated = await tx.lease.updateMany({
          where: { id: lease.id, societyId, status: { not: "RESILIE" }, exitDate: null },
          data: { exitDate },
        });
        if (updated.count !== 1) throw new Error("LEASE_ALREADY_TERMINATED");
      } else {
        const done = await applyLeaseTermination(tx, { societyId, leaseId: lease.id, exitDate, lotIds });
        if (!done) throw new Error("LEASE_ALREADY_TERMINATED");
      }
      await tx.legalEvent.create({
        data: {
          societyId,
          leaseId: lease.id,
          type: "AUTRE",
          title: EXIT_EVENT_TITLE,
          description: [
            scheduled
              ? `Sortie programmée (remise des clés) le ${fmt(exitDate)} : le bail reste actif jusqu'à cette date.`
              : `Sortie effective (remise des clés) le ${fmt(exitDate)}.`,
            ...(depositRefundDueDate
              ? [
                  data.inventoryConforms
                    ? "État des lieux de sortie conforme à l'état des lieux d'entrée : restitution du dépôt sous un mois."
                    : "État des lieux de sortie non conforme : restitution du dépôt sous deux mois.",
                  `Restitution du dépôt de garantie due au plus tard le ${fmt(depositRefundDueDate)} (art. 22 de la loi du 6 juillet 1989).`,
                ]
              : [
                  data.inventoryConforms
                    ? "État des lieux de sortie conforme à l'état des lieux d'entrée."
                    : "État des lieux de sortie non conforme.",
                  SUBLEASE_DEPOSIT_REFUND_TEXT,
                ]),
          ].join("\n"),
          eventDate: exitDate,
          dueDate: depositRefundDueDate,
          status: "EN_COURS",
        },
      });
      // A276 : chaque brouillon lu avant la transaction n'est supprimé ou
      // réécrit que s'il est ENCORE un brouillon (écriture conditionnée au
      // statut, qui verrouille la ligne jusqu'au commit). Un brouillon validé
      // entre-temps interrompt toute la sortie : rien n'est écrit.
      if (draftsToDelete.length > 0) {
        const { count } = await tx.invoice.deleteMany({
          where: { id: { in: draftsToDelete.map((inv) => inv.id) }, societyId, status: "BROUILLON" },
        });
        if (count !== draftsToDelete.length) throw new ExitDraftConflictError();
      }
      const ids: string[] = [];
      for (const { part, draft } of draftsToUpdate) {
        if (!draft) continue;
        const { count } = await tx.invoice.updateMany({
          where: { id: draft.id, societyId, status: "BROUILLON" },
          data: {
            tenantId: part.tenantId,
            periodStart: part.periodStart,
            periodEnd: part.periodEnd,
            ...exitInvoiceData(part),
          },
        });
        if (count !== 1) throw new ExitDraftConflictError();
        await tx.invoiceLine.deleteMany({ where: { invoiceId: draft.id } });
        await tx.invoiceLine.createMany({ data: part.lines.map((line) => ({ ...line, invoiceId: draft.id })) });
        ids.push(draft.id);
      }
      for (const finalInvoice of finalInvoices) {
        const invoice = await tx.invoice.create({ data: finalInvoice, select: { id: true } });
        ids.push(invoice.id);
      }
      return ids;
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Lease",
      entityId: lease.id,
      details: {
        action: scheduled ? "LEASE_EXIT_SCHEDULED" : "LEASE_EXIT",
        exitDate: exitDate.toISOString(),
        inventoryConforms: data.inventoryConforms,
        depositRefundDueDate: depositRefundDueDate?.toISOString() ?? null,
        finalInvoiceIds: created,
        draftsUpdated: draftsToUpdate.map((plan) => plan.draft?.id),
        draftsDeleted: draftsToDelete.map((inv) => inv.id),
        holders: exit.parts.map((part) => ({ tenantId: part.tenantId, totalHT: part.totalHT })),
      },
    });

    // Webhook (API publique) : résiliation effective seulement (une sortie programmée
    // est annoncée par la tâche quotidienne le jour de la sortie).
    if (!scheduled) await emitLeasesTerminated(societyId, [lease.id]);

    revalidateLease(societyId, lease.id, lease.tenantId);
    for (const part of exit.parts) {
      if (part.tenantId !== lease.tenantId) revalidatePath(`/locataires/${part.tenantId}`);
    }
    revalidatePath("/facturation");
    revalidatePath("/patrimoine/immeubles");
    revalidateSocietyAnalytics(societyId);
    return {
      success: true,
      data: {
        finalInvoiceId: created[0] ?? null,
        finalInvoiceIds: created,
        depositRefundDueDate: depositRefundDueDate?.toISOString() ?? null,
        scheduled,
        warnings,
      },
    };
  } catch (error) {
    if (error instanceof Error && error.message === "LEASE_ALREADY_TERMINATED") {
      return { success: false, error: "Ce bail est déjà résilié" };
    }
    if (error instanceof ExitDraftConflictError) return { success: false, error: error.message };
    return handleError(error, "recordLeaseExit", "Erreur lors de l'enregistrement de la sortie");
  }
}

// ─── Dépôt de garantie ──────────────────────────────────────────────────────

async function findLeaseForDeposit(societyId: string, leaseId: string) {
  return prisma.lease.findFirst({
    where: { id: leaseId, societyId, deletedAt: null },
    select: { id: true, tenantId: true, leaseType: true },
  });
}

/**
 * Mise en ligne de la règle de la majoration (sous-location), lue AVANT toute transaction
 * interactive : `getSubleaseLatePenaltyCutover` passe par le client global et prendrait
 * une seconde connexion du pool pendant que la transaction garde la sienne.
 */
async function subleaseCutoverFor(leaseType: string | null | undefined): Promise<Date | null> {
  return leaseType === "SOUS_LOCATION" ? getSubleaseLatePenaltyCutover() : null;
}

export async function addDepositRetention(
  societyId: string,
  input: AddDepositRetentionInput,
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "baux", permission: "write" });
    const parsed = addDepositRetentionSchema.safeParse(input);
    if (!parsed.success) return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };

    const lease = await findLeaseForDeposit(societyId, parsed.data.leaseId);
    if (!lease) return { success: false, error: "Bail introuvable" };

    const tenantBalance = await loadTenantBalance(societyId, lease.tenantId);
    const subleaseLatePenaltyCutover = await subleaseCutoverFor(lease.leaseType);
    const movement = await prisma.$transaction(async (tx) => {
      const created = await tx.depositMovement.create({
        data: { leaseId: lease.id, type: "RETENUE", amount: parsed.data.amount, reason: parsed.data.reason },
        select: { id: true },
      });
      await reconcileDepositState(tx, { societyId, leaseId: lease.id, tenantBalance, now: new Date(), subleaseLatePenaltyCutover });
      return created;
    });
    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "DepositMovement",
      entityId: movement.id,
      details: { leaseId: lease.id, type: "RETENUE", amount: parsed.data.amount, reason: parsed.data.reason },
    });
    revalidateLease(societyId, lease.id, lease.tenantId);
    return { success: true, data: { id: movement.id } };
  } catch (error) {
    return handleError(error, "addDepositRetention", "Erreur lors de l'ajout de la retenue");
  }
}

export async function deleteDepositMovement(societyId: string, movementId: string): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "baux", permission: "delete" });
    if (typeof movementId !== "string" || movementId.length === 0) return { success: false, error: "Mouvement introuvable" };

    // Anti-IDOR : le mouvement doit appartenir à un bail de la société.
    const movement = await prisma.depositMovement.findFirst({
      where: { id: movementId, lease: { societyId, deletedAt: null } },
      select: { id: true, leaseId: true, type: true, amount: true, lease: { select: { tenantId: true, leaseType: true } } },
    });
    if (!movement) return { success: false, error: "Mouvement introuvable" };

    // A27 (17/12/2026) : la suppression et le recalcul de l'état du dépôt (reste à restituer,
    // événement « Sortie du locataire » résolu ou rouvert, retard) forment une seule transaction.
    const tenantBalance = await loadTenantBalance(societyId, movement.lease.tenantId);
    const subleaseLatePenaltyCutover = await subleaseCutoverFor(movement.lease.leaseType);
    await prisma.$transaction(async (tx) => {
      await tx.depositMovement.delete({ where: { id: movement.id } });
      await reconcileDepositState(tx, { societyId, leaseId: movement.leaseId, tenantBalance, now: new Date(), subleaseLatePenaltyCutover });
    });
    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "DELETE",
      entity: "DepositMovement",
      entityId: movement.id,
      details: { leaseId: movement.leaseId, type: movement.type, amount: movement.amount },
    });
    revalidateLease(societyId, movement.leaseId, movement.lease.tenantId);
    return { success: true };
  } catch (error) {
    return handleError(error, "deleteDepositMovement", "Erreur lors de la suppression du mouvement");
  }
}

type DepositTx = Pick<typeof prisma, "lease" | "depositMovement" | "legalEvent" | "invoice">;

/** Solde du compte locataire (factures validées), lu hors transaction : le mouvement ne le modifie pas. */
async function loadTenantBalance(societyId: string, tenantId: string): Promise<number> {
  const balances = await computeTenantBalances(societyId, [tenantId]);
  return Math.round((balances.get(tenantId) ?? 0) * 100) / 100;
}

/**
 * Recalcule l'état du dépôt de garantie après tout ajout ou suppression de mouvement (A27,
 * 17/12/2026), dans la transaction du mouvement :
 * - `depositReturnAmount` = total des restitutions ; `depositReturnedAt` = date de la restitution
 *   qui solde le dépôt (null tant que le reste à restituer n'est pas nul) ;
 * - type des restitutions : la dernière est TOTALE seulement si elle solde le dépôt, les autres PARTIELLE ;
 * - événement « Sortie du locataire » : résolu seulement si le reste à restituer est nul, rouvert
 *   (EN_COURS) sinon — l'indicateur de retard se recalcule à partir du même état.
 */
async function reconcileDepositState(
  tx: DepositTx,
  params: {
    societyId: string;
    leaseId: string;
    tenantBalance: number;
    now: Date;
    /** Lue avant la transaction (`subleaseCutoverFor`), jamais dans la transaction. */
    subleaseLatePenaltyCutover: Date | null;
  },
) {
  const { societyId, leaseId } = params;
  const lease = await tx.lease.findFirst({
    where: { id: leaseId, societyId },
    select: {
      leaseType: true, currentRentHT: true, paymentFrequency: true, depositAmount: true,
      depositMovements: { select: { id: true, type: true, amount: true, reason: true, createdAt: true } },
      legalEvents: {
        where: { type: "AUTRE", title: EXIT_EVENT_TITLE },
        select: { id: true, status: true, dueDate: true },
        orderBy: { eventDate: "desc" },
      },
    },
  });
  if (!lease) return;
  const drafts = await tx.invoice.findMany({
    where: { societyId, leaseId, status: "BROUILLON", invoiceType: { not: "QUITTANCE" } },
    select: { totalTTC: true },
  });
  const exitEvent = lease.legalEvents[0] ?? null;
  const settlement = computeDepositSettlement({
    leaseType: lease.leaseType,
    monthlyRentHT: monthlyRentFromPeriodRent(lease.currentRentHT, lease.paymentFrequency),
    depositAmount: lease.depositAmount,
    movements: lease.depositMovements,
    depositRefundDueDate: exitEvent?.dueDate ?? null,
    tenantBalance: params.tenantBalance,
    draftInvoicesTTC: drafts.reduce((s, i) => s + i.totalTTC, 0),
    now: params.now,
    subleaseLatePenaltyCutover: lease.leaseType === "SOUS_LOCATION" ? params.subleaseLatePenaltyCutover : null,
  });

  const { refunds } = settlement;
  const total = Math.round(refunds.reduce((s, r) => s + r.amount, 0) * 100) / 100;
  await tx.lease.updateMany({
    where: { id: leaseId, societyId },
    data: {
      depositReturnAmount: refunds.length > 0 ? total : null,
      depositReturnedAt: settlement.settledAt,
    },
  });

  // Type des restitutions cohérent avec l'état recalculé.
  const totalId = settlement.settled ? refunds[refunds.length - 1].id : null;
  const toPartial = refunds.filter((r) => r.id !== totalId && r.type !== "RESTITUTION_PARTIELLE").map((r) => r.id);
  if (toPartial.length > 0) {
    await tx.depositMovement.updateMany({ where: { id: { in: toPartial }, leaseId }, data: { type: "RESTITUTION_PARTIELLE" } });
  }
  const lastRefund = totalId ? refunds[refunds.length - 1] : null;
  if (lastRefund && lastRefund.type !== "RESTITUTION_TOTALE") {
    await tx.depositMovement.updateMany({ where: { id: lastRefund.id, leaseId }, data: { type: "RESTITUTION_TOTALE" } });
  }

  if (!exitEvent) return;
  if (settlement.settled && settlement.settledAt) {
    if (exitEvent.status !== "RESOLU") {
      await tx.legalEvent.updateMany({
        where: { id: exitEvent.id, societyId },
        data: {
          status: "RESOLU",
          ...legalEventResolutionFields("RESOLU", {
            at: settlement.settledAt,
            note: `Dépôt de garantie restitué le ${fmt(settlement.settledAt)}`,
          }),
        },
      });
    }
  } else if (settlement.statement.remainingToRefund > 0 && exitEvent.status === "RESOLU") {
    await tx.legalEvent.updateMany({
      where: { id: exitEvent.id, societyId },
      data: { status: "EN_COURS", ...legalEventResolutionFields("EN_COURS") },
    });
  }
}

/** Restitution supérieure au reste à restituer (A281) : montants en euros. */
export type DepassementRestitution = { resteARestituer: number; montant: number; depassement: number };

export async function recordDepositRefund(
  societyId: string,
  input: RecordDepositRefundInput,
): Promise<ActionResult<{ id: string; latePenalty: number }> & { depassementRestitution?: DepassementRestitution }> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "baux", permission: "write" });
    const parsed = recordDepositRefundSchema.safeParse(input);
    if (!parsed.success) return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };

    const summary = await loadExitSummary(societyId, parsed.data.leaseId, new Date(parsed.data.refundedAt));
    if (!summary) return { success: false, error: "Bail introuvable" };
    if (!summary.exitDate) return { success: false, error: "Enregistrez d'abord la sortie du locataire" };

    const refundedAt = toUtcDay(new Date(parsed.data.refundedAt));
    // A281 : restituer plus que le reste à restituer rend le locataire débiteur
    // de l'écart. Refus tant que le dépassement n'est pas confirmé explicitement.
    const resteARestituer = summary.statement.remainingToRefund;
    const depassement = Math.round((parsed.data.amount - resteARestituer) * 100) / 100;
    if (depassement > 0.005 && !parsed.data.confirmerDepassement) {
      const eur = (v: number) => `${v.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
      return {
        success: false,
        error:
          `Le montant restitué (${eur(parsed.data.amount)}) dépasse le reste à restituer (${eur(resteARestituer)}) ` +
          `de ${eur(depassement)} : le locataire deviendrait débiteur de cette somme. ` +
          "Corrigez le montant ou confirmez explicitement ce dépassement.",
        depassementRestitution: { resteARestituer, montant: parsed.data.amount, depassement },
      };
    }
    const isTotal = parsed.data.amount >= resteARestituer - 0.005;
    const subleaseLatePenaltyCutover = await subleaseCutoverFor(summary.leaseType);
    const movement = await prisma.$transaction(async (tx) => {
      const created = await tx.depositMovement.create({
        data: {
          leaseId: summary.leaseId,
          type: isTotal ? "RESTITUTION_TOTALE" : "RESTITUTION_PARTIELLE",
          amount: parsed.data.amount,
          reason: summary.latePenalty.amount > 0
            ? `Restitution du ${fmt(refundedAt)}, dont majoration de retard ${summary.latePenalty.amount.toLocaleString("fr-FR", { minimumFractionDigits: 2 })} € (art. 22)`
            : `Restitution du ${fmt(refundedAt)}`,
          createdAt: refundedAt,
        },
        select: { id: true },
      });
      // Montant, type des restitutions, événement de sortie résolu ou non : recalculés ensemble.
      await reconcileDepositState(tx, {
        societyId,
        leaseId: summary.leaseId,
        tenantBalance: summary.tenantBalance,
        now: refundedAt,
        subleaseLatePenaltyCutover,
      });
      return created;
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "DepositMovement",
      entityId: movement.id,
      details: {
        leaseId: summary.leaseId,
        type: isTotal ? "RESTITUTION_TOTALE" : "RESTITUTION_PARTIELLE",
        amount: parsed.data.amount,
        refundedAt: refundedAt.toISOString(),
        latePenalty: summary.latePenalty.amount,
        ...(depassement > 0.005 ? { depassementConfirme: depassement } : {}),
      },
    });
    revalidateLease(societyId, summary.leaseId, summary.tenantId);
    return { success: true, data: { id: movement.id, latePenalty: summary.latePenalty.amount } };
  } catch (error) {
    return handleError(error, "recordDepositRefund", "Erreur lors de l'enregistrement de la restitution");
  }
}

// ─── Synthèse : préavis, dépôt, solde de tout compte ────────────────────────

export type LeaseExitSummary = {
  leaseId: string;
  tenantId: string;
  leaseType: string;
  status: string;
  exitDate: Date | null;
  /** Sortie programmée (A77) : enregistrée à une date future, bail encore actif. */
  scheduledExit: boolean;
  monthlyRentHT: number;
  notice: { id: string; title: string; eventDate: Date; dueDate: Date | null; description: string | null } | null;
  /** Null pour une sous-location (aucun délai légal de restitution, art. 8). */
  depositRefundDueDate: Date | null;
  depositOverdue: boolean;
  latePenalty: { monthsLate: number; amount: number };
  /** Sous-location : majoration comprise dans une restitution datée au plus tard le jour de la mise en ligne de la nouvelle règle, réglée (dans `statement.latePenalty`). */
  acquiredLatePenalty: number;
  movements: Array<{ id: string; type: string; amount: number; reason: string | null; createdAt: Date }>;
  draftInvoices: Array<{ id: string; totalTTC: number; periodStart: Date | null; periodEnd: Date | null }>;
  tenantBalance: number;
  statement: FinalStatement;
};

async function loadExitSummary(societyId: string, leaseId: string, now: Date): Promise<LeaseExitSummary | null> {
  const lease = await prisma.lease.findFirst({
    where: { id: leaseId, societyId, deletedAt: null },
    select: {
      id: true, tenantId: true, leaseType: true, status: true, exitDate: true,
      currentRentHT: true, paymentFrequency: true, depositAmount: true,
      depositMovements: {
        select: { id: true, type: true, amount: true, reason: true, createdAt: true },
        orderBy: { createdAt: "asc" },
      },
      legalEvents: {
        where: { OR: [{ type: "CONGE" }, { type: "AUTRE", title: EXIT_EVENT_TITLE }] },
        select: { id: true, type: true, title: true, eventDate: true, dueDate: true, description: true, status: true },
        orderBy: { eventDate: "desc" },
      },
    },
  });
  if (!lease) return null;

  const [balances, draftInvoices] = await Promise.all([
    computeTenantBalances(societyId, [lease.tenantId]),
    prisma.invoice.findMany({
      where: { societyId, leaseId: lease.id, status: "BROUILLON", invoiceType: { not: "QUITTANCE" } },
      select: { id: true, totalTTC: true, periodStart: true, periodEnd: true },
      orderBy: { createdAt: "desc" },
    }),
  ]);
  const tenantBalance = Math.round((balances.get(lease.tenantId) ?? 0) * 100) / 100;

  const notice = lease.legalEvents.find((e) => e.type === "CONGE") ?? null;
  const exitEvent = lease.legalEvents.find((e) => e.type === "AUTRE") ?? null;
  const movements = lease.depositMovements;
  const monthlyRentHT = monthlyRentFromPeriodRent(lease.currentRentHT, lease.paymentFrequency);
  const depositRefundDueDate = exitEvent?.dueDate ?? null;
  // Même calcul que le recalcul transactionnel (A27) : soldé seulement si le reste à restituer est nul.
  const settlement = computeDepositSettlement({
    leaseType: lease.leaseType,
    monthlyRentHT,
    depositAmount: lease.depositAmount,
    movements,
    depositRefundDueDate,
    tenantBalance,
    draftInvoicesTTC: draftInvoices.reduce((s, i) => s + i.totalTTC, 0),
    now,
    subleaseLatePenaltyCutover: await subleaseCutoverFor(lease.leaseType),
  });
  const { latePenalty, statement } = settlement;

  return {
    leaseId: lease.id,
    tenantId: lease.tenantId,
    leaseType: lease.leaseType,
    status: lease.status,
    exitDate: lease.exitDate,
    scheduledExit: lease.status !== "RESILIE" && Boolean(lease.exitDate) && Boolean(exitEvent),
    monthlyRentHT,
    notice: notice
      ? { id: notice.id, title: notice.title, eventDate: notice.eventDate, dueDate: notice.dueDate, description: notice.description }
      : null,
    // Échéance historique conservée pour le calcul ; jamais affichée pour une sous-location.
    depositRefundDueDate: hasDepositRefundDeadline(lease.leaseType) ? depositRefundDueDate : null,
    depositOverdue: settlement.overdue,
    latePenalty,
    acquiredLatePenalty: settlement.acquiredLatePenalty,
    movements,
    draftInvoices,
    tenantBalance,
    statement,
  };
}

export async function getLeaseExitSummary(societyId: string, leaseId: string): Promise<LeaseExitSummary | null> {
  try {
    const context = await getOptionalSocietyActionContext(societyId, { module: "baux", permission: "read" });
    if (!context) return null;
    return await loadExitSummary(societyId, leaseId, new Date());
  } catch (error) {
    console.error("[getLeaseExitSummary]", error);
    return null;
  }
}
