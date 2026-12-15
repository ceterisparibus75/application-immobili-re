"use server";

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
  computeDepositSettlement,
  computeNotice,
  EXIT_EVENT_TITLE,
  REDUCED_NOTICE_REASONS,
  type FinalStatement,
  type NoticeGivenBy,
} from "@/lib/lease-exit";
import { buildExitInvoiceLines, toUtcDay } from "@/lib/lease-exit-prorata";
import { getLeaseTermStatus } from "@/lib/lease-term";
import { monthlyRentFromPeriodRent } from "@/validations/lease-legal";
import { computeRentForPeriod, rentAmendmentsSelect, rentHistory, validatedRevisionsSelect } from "@/lib/rent-period";
import { computeTenantBalances } from "@/lib/tenant-balances";
import { revalidateSocietyAnalytics } from "@/lib/revalidate-analytics";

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
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");
    const parsed = recordLeaseNoticeSchema.safeParse(input);
    if (!parsed.success) return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };
    const data = parsed.data;

    const lease = await prisma.lease.findFirst({
      where: { id: data.leaseId, societyId, deletedAt: null },
      select: {
        id: true, tenantId: true, leaseType: true, status: true, startDate: true,
        endDate: true, durationMonths: true, exitDate: true,
      },
    });
    if (!lease) return { success: false, error: "Bail introuvable" };
    if (lease.status === "RESILIE") return { success: false, error: "Ce bail est déjà résilié" };

    const term = getLeaseTermStatus(lease);
    const notice = computeNotice({
      leaseType: lease.leaseType,
      givenBy: data.givenBy as NoticeGivenBy,
      noticeDate: new Date(data.noticeDate),
      reducedNotice: data.reducedNotice,
      leaseStartDate: lease.startDate,
      currentTermEnd: term.currentTermEnd,
    });
    if (notice.rule.months === null) {
      return { success: false, error: notice.rule.note ?? "Congé impossible pour ce type de bail" };
    }

    const by = data.givenBy === "LOCATAIRE" ? "le locataire" : "le bailleur";
    const reducedLabel =
      data.reducedNotice && data.reducedReason ? ` — préavis réduit : ${REDUCED_NOTICE_REASONS[data.reducedReason]}` : "";
    const description = [
      `Congé donné par ${by}, reçu le ${fmt(new Date(data.noticeDate))}.`,
      `Préavis de ${notice.rule.months} mois (${notice.rule.basis})${reducedLabel}.`,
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
        noticeMonths: notice.rule.months,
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

export async function recordLeaseExit(
  societyId: string,
  input: RecordLeaseExitInput,
): Promise<ActionResult<{ finalInvoiceId: string | null; depositRefundDueDate: string; warnings: string[] }>> {
  try {
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");
    const parsed = recordLeaseExitSchema.safeParse(input);
    if (!parsed.success) return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };
    const data = parsed.data;
    const exitDate = toUtcDay(new Date(data.exitDate));

    const lease = await prisma.lease.findFirst({
      where: { id: data.leaseId, societyId, deletedAt: null },
      select: {
        id: true, tenantId: true, leaseType: true, status: true, startDate: true, entryDate: true,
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
      },
    });
    if (!lease) return { success: false, error: "Bail introuvable" };
    if (lease.status === "RESILIE") return { success: false, error: "Ce bail est déjà résilié" };
    if (exitDate.getTime() < toUtcDay(lease.startDate).getTime()) {
      return { success: false, error: "La date de sortie ne peut pas précéder le début du bail" };
    }

    const warnings: string[] = [];
    const depositRefundDueDate = computeDepositRefundDueDate(exitDate, data.inventoryConforms);

    // Facture de la dernière période, au prorata des jours occupés.
    let finalInvoice: Parameters<typeof prisma.invoice.create>[0]["data"] | null = null;
    if (data.createFinalInvoice) {
      const anchor =
        lease.billingAnchorMonth != null && lease.billingAnchorDay != null
          ? { month: lease.billingAnchorMonth, day: lease.billingAnchorDay }
          : null;
      const probe = buildExitInvoiceLines({
        exitDate,
        frequency: lease.paymentFrequency,
        annualAnchor: anchor,
        periodRentHT: 0,
        rentVatRate: 0,
        monthlyCharges: [],
        lotLabel: "",
      });
      const alreadyInvoiced = await prisma.invoice.findFirst({
        where: {
          societyId,
          leaseId: lease.id,
          invoiceType: "APPEL_LOYER",
          status: { not: "ANNULEE" },
          periodStart: { lte: probe.periodEnd },
          periodEnd: { gte: probe.periodStart },
        },
        select: { id: true, invoiceNumber: true },
      });
      const periodRentHT = computeRentForPeriod(
        lease.startDate,
        lease.currentRentHT,
        lease.progressiveRent,
        lease.rentFreeMonths ?? 0,
        lease.rentSteps,
        lease.entryDate,
        probe.periodStart,
        rentHistory(lease.rentRevisions, lease.amendments),
      );
      const vatRate = lease.vatApplicable ? lease.vatRate : 0;
      const charges = lease.chargeProvisions.filter(
        (cp) => cp.startDate.getTime() <= exitDate.getTime() && (!cp.endDate || cp.endDate.getTime() >= probe.periodStart.getTime()),
      );
      const exitLines = buildExitInvoiceLines({
        exitDate,
        frequency: lease.paymentFrequency,
        annualAnchor: anchor,
        periodRentHT,
        rentVatRate: vatRate,
        monthlyCharges: charges,
        lotLabel: lease.lot ? `${lease.lot.building.name} – Lot ${lease.lot.number}` : "",
      });

      if (alreadyInvoiced) {
        // Jours postérieurs à la sortie déjà facturés : période complète − prorata.
        const periodMonths = { MENSUEL: 1, TRIMESTRIEL: 3, SEMESTRIEL: 6, ANNUEL: 12 }[lease.paymentFrequency] ?? 1;
        const fullPeriodHT = periodRentHT + charges.reduce((s, c) => s + c.monthlyAmount * periodMonths, 0);
        const notOccupiedHT = Math.max(0, Math.round((fullPeriodHT - exitLines.totalHT) * 100) / 100);
        warnings.push(
          `La période du ${fmt(exitLines.periodStart)} au ${fmt(exitLines.periodEnd)} est déjà facturée${
            alreadyInvoiced.invoiceNumber ? ` (facture ${alreadyInvoiced.invoiceNumber})` : ""
          } : aucune facture de sortie créée. Émettez un avoir d'environ ${notOccupiedHT.toLocaleString("fr-FR", {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          })} € HT pour les jours postérieurs à la sortie.`,
        );
      } else if (exitLines.lines.length > 0) {
        const today = toUtcDay(new Date());
        finalInvoice = {
          societyId,
          tenantId: lease.tenantId,
          leaseId: lease.id,
          invoiceType: "APPEL_LOYER",
          status: "BROUILLON",
          issueDate: today,
          dueDate: exitDate.getTime() > today.getTime() ? exitDate : today,
          periodStart: exitLines.periodStart,
          periodEnd: exitDate,
          totalHT: exitLines.totalHT,
          totalVAT: exitLines.totalVAT,
          totalTTC: exitLines.totalTTC,
          note: `Dernière échéance au prorata jusqu'au ${fmt(exitDate)}, date de sortie du locataire.`,
          lines: { create: exitLines.lines },
        };
      }
    }

    const lotIds = lease.leaseLots.map((ll) => ll.lotId);
    const created = await prisma.$transaction(async (tx) => {
      const updated = await tx.lease.updateMany({
        where: { id: lease.id, societyId, status: { not: "RESILIE" } },
        data: { status: "RESILIE", exitDate },
      });
      if (updated.count !== 1) throw new Error("LEASE_ALREADY_TERMINATED");

      if (lotIds.length > 0) {
        await tx.lot.updateMany({
          where: { id: { in: lotIds }, building: { societyId } },
          data: { status: "VACANT", currentRent: null },
        });
      }
      await tx.leaseTenantHistory.updateMany({
        where: { societyId, leaseId: lease.id, endDate: null },
        data: { endDate: exitDate },
      });
      await tx.legalEvent.updateMany({
        where: { societyId, leaseId: lease.id, type: "CONGE", status: { in: ["OUVERT", "EN_COURS"] } },
        data: { status: "RESOLU", resolvedAt: new Date(), resolvedNote: `Sortie effective le ${fmt(exitDate)}` },
      });
      await tx.legalEvent.create({
        data: {
          societyId,
          leaseId: lease.id,
          type: "AUTRE",
          title: EXIT_EVENT_TITLE,
          description: [
            `Sortie effective (remise des clés) le ${fmt(exitDate)}.`,
            data.inventoryConforms
              ? "État des lieux de sortie conforme à l'état des lieux d'entrée : restitution du dépôt sous un mois."
              : "État des lieux de sortie non conforme : restitution du dépôt sous deux mois.",
            `Restitution du dépôt de garantie due au plus tard le ${fmt(depositRefundDueDate)} (art. 22 de la loi du 6 juillet 1989).`,
          ].join("\n"),
          eventDate: exitDate,
          dueDate: depositRefundDueDate,
          status: "EN_COURS",
        },
      });
      if (finalInvoice) {
        const invoice = await tx.invoice.create({ data: finalInvoice, select: { id: true } });
        return invoice.id;
      }
      return null;
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Lease",
      entityId: lease.id,
      details: {
        action: "LEASE_EXIT",
        exitDate: exitDate.toISOString(),
        inventoryConforms: data.inventoryConforms,
        depositRefundDueDate: depositRefundDueDate.toISOString(),
        finalInvoiceId: created,
      },
    });

    revalidateLease(societyId, lease.id, lease.tenantId);
    revalidatePath("/facturation");
    revalidatePath("/patrimoine/immeubles");
    revalidateSocietyAnalytics(societyId);
    return {
      success: true,
      data: { finalInvoiceId: created, depositRefundDueDate: depositRefundDueDate.toISOString(), warnings },
    };
  } catch (error) {
    if (error instanceof Error && error.message === "LEASE_ALREADY_TERMINATED") {
      return { success: false, error: "Ce bail est déjà résilié" };
    }
    return handleError(error, "recordLeaseExit", "Erreur lors de l'enregistrement de la sortie");
  }
}

// ─── Dépôt de garantie ──────────────────────────────────────────────────────

async function findLeaseForDeposit(societyId: string, leaseId: string) {
  return prisma.lease.findFirst({
    where: { id: leaseId, societyId, deletedAt: null },
    select: { id: true, tenantId: true },
  });
}

export async function addDepositRetention(
  societyId: string,
  input: AddDepositRetentionInput,
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");
    const parsed = addDepositRetentionSchema.safeParse(input);
    if (!parsed.success) return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };

    const lease = await findLeaseForDeposit(societyId, parsed.data.leaseId);
    if (!lease) return { success: false, error: "Bail introuvable" };

    const tenantBalance = await loadTenantBalance(societyId, lease.tenantId);
    const movement = await prisma.$transaction(async (tx) => {
      const created = await tx.depositMovement.create({
        data: { leaseId: lease.id, type: "RETENUE", amount: parsed.data.amount, reason: parsed.data.reason },
        select: { id: true },
      });
      await reconcileDepositState(tx, { societyId, leaseId: lease.id, tenantBalance, now: new Date() });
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
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");
    if (typeof movementId !== "string" || movementId.length === 0) return { success: false, error: "Mouvement introuvable" };

    // Anti-IDOR : le mouvement doit appartenir à un bail de la société.
    const movement = await prisma.depositMovement.findFirst({
      where: { id: movementId, lease: { societyId, deletedAt: null } },
      select: { id: true, leaseId: true, type: true, amount: true, lease: { select: { tenantId: true } } },
    });
    if (!movement) return { success: false, error: "Mouvement introuvable" };

    // A27 (17/12/2026) : la suppression et le recalcul de l'état du dépôt (reste à restituer,
    // événement « Sortie du locataire » résolu ou rouvert, retard) forment une seule transaction.
    const tenantBalance = await loadTenantBalance(societyId, movement.lease.tenantId);
    await prisma.$transaction(async (tx) => {
      await tx.depositMovement.delete({ where: { id: movement.id } });
      await reconcileDepositState(tx, { societyId, leaseId: movement.leaseId, tenantBalance, now: new Date() });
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
  params: { societyId: string; leaseId: string; tenantBalance: number; now: Date },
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
          resolvedAt: settlement.settledAt,
          resolvedNote: `Dépôt de garantie restitué le ${fmt(settlement.settledAt)}`,
        },
      });
    }
  } else if (settlement.statement.remainingToRefund > 0 && exitEvent.status === "RESOLU") {
    await tx.legalEvent.updateMany({
      where: { id: exitEvent.id, societyId },
      data: { status: "EN_COURS", resolvedAt: null, resolvedNote: null },
    });
  }
}

export async function recordDepositRefund(
  societyId: string,
  input: RecordDepositRefundInput,
): Promise<ActionResult<{ id: string; latePenalty: number }>> {
  try {
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");
    const parsed = recordDepositRefundSchema.safeParse(input);
    if (!parsed.success) return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };

    const summary = await loadExitSummary(societyId, parsed.data.leaseId, new Date(parsed.data.refundedAt));
    if (!summary) return { success: false, error: "Bail introuvable" };
    if (!summary.exitDate) return { success: false, error: "Enregistrez d'abord la sortie du locataire" };

    const refundedAt = toUtcDay(new Date(parsed.data.refundedAt));
    const isTotal = parsed.data.amount >= summary.statement.remainingToRefund - 0.005;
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
  monthlyRentHT: number;
  notice: { id: string; title: string; eventDate: Date; dueDate: Date | null; description: string | null } | null;
  depositRefundDueDate: Date | null;
  depositOverdue: boolean;
  latePenalty: { monthsLate: number; amount: number };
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
  });
  const { latePenalty, statement } = settlement;

  return {
    leaseId: lease.id,
    tenantId: lease.tenantId,
    leaseType: lease.leaseType,
    status: lease.status,
    exitDate: lease.exitDate,
    monthlyRentHT,
    notice: notice
      ? { id: notice.id, title: notice.title, eventDate: notice.eventDate, dueDate: notice.dueDate, description: notice.description }
      : null,
    depositRefundDueDate,
    depositOverdue: settlement.overdue,
    latePenalty,
    movements,
    draftInvoices,
    tenantBalance,
    statement,
  };
}

export async function getLeaseExitSummary(societyId: string, leaseId: string): Promise<LeaseExitSummary | null> {
  try {
    const context = await getOptionalSocietyActionContext(societyId);
    if (!context) return null;
    return await loadExitSummary(societyId, leaseId, new Date());
  } catch (error) {
    console.error("[getLeaseExitSummary]", error);
    return null;
  }
}
