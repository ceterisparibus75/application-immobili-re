"use server";

import {
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import { prisma } from "@/lib/prisma";
import { roundInvoiceLines } from "@/lib/invoice-rounding";
import { ForbiddenError } from "@/lib/permissions";
import { createAuditLog } from "@/lib/audit";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/actions/society";
import {
  completeManagementReportSchema,
  createManagementReportSchema,
} from "@/validations/management-report";
import { analyzeManagementReport } from "@/lib/management-report-ai";
import type { Prisma } from "@/generated/prisma/client";
import {
  downloadSocietyStorageFile,
  extractSocietyStoragePath,
  storageViewUrl,
} from "@/lib/society-storage";
import { consumeAiQuota } from "@/lib/ai-quota";
// Numérotation partagée (table de compteurs) : l'ancienne copie locale
// « lecture puis mise à jour » n'était pas atomique (doublons possibles).
import { getNextInvoiceNumber } from "@/actions/invoice-shared";
import { revalidateSocietyAnalytics } from "@/lib/revalidate-analytics";
import { emitInvoiceEvents, emitPaymentOutcome } from "@/lib/webhooks/business-events";
import { holdersForPeriod, primaryLotIdAt, tenantHistoriesSelect } from "@/lib/lease-state-at";
import { getParisDateParts } from "@/lib/paris-date";
import {
  MANAGEMENT_REPORT_REQUIRED_FIELDS,
  managementReportBlockingReason,
  missingManagementReportFields,
  parseReportAmount,
  parseReportDate,
  withManualFields,
  type ManagementReportRequiredField,
} from "@/lib/management-report-completeness";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Refus métier levé dans une transaction : annule la transaction, message affiché tel quel. */
class ManagementReportRefusal extends Error {}

const ALREADY_RECONCILED = "Ce compte rendu est déjà rapproché";
const NOT_FOUND = "Compte rendu de gestion introuvable";
const GONE = "Ce compte rendu n'existe plus";

function formatPeriodLabel(start: Date, end: Date): string {
  const fmt = (d: Date) =>
    d.toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
  return `${fmt(start)} - ${fmt(end)}`;
}

// ---------------------------------------------------------------------------
// 1. getManagementReports
// ---------------------------------------------------------------------------

export async function getManagementReports(
  societyId: string,
  leaseId?: string
): Promise<ActionResult<{ reports: unknown[] }>> {
  try {
    await requireSocietyActionContext(societyId, "GESTIONNAIRE");

    const where: Prisma.ManagementReportWhereInput = { societyId };
    if (leaseId) {
      where.leaseId = leaseId;
    }

    const reports = await prisma.managementReport.findMany({
      where,
      include: {
        lease: {
          include: {
            tenant: {
              select: {
                id: true,
                firstName: true,
                lastName: true,
                companyName: true,
              },
            },
            lot: {
              include: {
                building: {
                  select: { id: true, name: true },
                },
              },
            },
          },
        },
      },
      orderBy: { periodStart: "desc" },
    });

    return { success: true, data: { reports } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifie" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[getManagementReports]", error);
    return { success: false, error: "Erreur lors de la recuperation des comptes rendus de gestion" };
  }
}

// ---------------------------------------------------------------------------
// 2. getManagementReportById
// ---------------------------------------------------------------------------

export async function getManagementReportById(
  societyId: string,
  reportId: string
): Promise<ActionResult<{ report: unknown }>> {
  try {
    await requireSocietyActionContext(societyId, "GESTIONNAIRE");

    const report = await prisma.managementReport.findFirst({
      where: { id: reportId, societyId },
      include: {
        lease: {
          include: {
            tenant: {
              select: {
                id: true,
                firstName: true,
                lastName: true,
                companyName: true,
              },
            },
            lot: {
              include: {
                building: {
                  select: { id: true, name: true },
                },
              },
            },
          },
        },
      },
    });

    if (!report) return { success: false, error: NOT_FOUND };

    return { success: true, data: { report } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifie" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[getManagementReportById]", error);
    return { success: false, error: "Erreur lors de la recuperation du compte rendu de gestion" };
  }
}

// ---------------------------------------------------------------------------
// 3. uploadAndAnalyzeReport
// ---------------------------------------------------------------------------

export async function uploadAndAnalyzeReport(
  societyId: string,
  leaseId: string,
  fileUrl: string,
  fileStoragePath: string
): Promise<ActionResult<{ id: string; report: unknown; missingFields: ManagementReportRequiredField[] }>> {
  try {
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

    // Fetch lease with context for AI
    const lease = await prisma.lease.findFirst({
      where: { id: leaseId, societyId },
      include: {
        tenant: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            companyName: true,
          },
        },
        lot: {
          include: {
            building: {
              select: { id: true, name: true, addressLine1: true, city: true },
            },
          },
        },
      },
    });

    if (!lease) return { success: false, error: "Bail introuvable" };
    if (!lease.isThirdPartyManaged) {
      return { success: false, error: "Ce bail n'est pas en gestion tiers" };
    }

    // Le fichier doit se trouver dans le stockage de la société : le chemin
    // est validé contre son préfixe et le fichier est lu côté serveur via
    // Supabase. L'URL fournie par le client n'est jamais récupérée (SSRF) ni
    // enregistrée telle quelle.
    const storagePath =
      extractSocietyStoragePath(fileStoragePath, societyId) ??
      (fileStoragePath ? null : extractSocietyStoragePath(fileUrl, societyId));
    if (!storagePath) {
      return { success: false, error: "Fichier non autorise : il doit etre depose dans l'espace de la societe" };
    }
    const file = await downloadSocietyStorageFile(storagePath, societyId);
    if (!file) {
      return { success: false, error: "Impossible de telecharger le fichier" };
    }
    const fileBuffer = file.buffer;

    // Build context for the AI
    const tenantName = lease.tenant.companyName
      ?? `${lease.tenant.firstName ?? ""} ${lease.tenant.lastName ?? ""}`.trim();
    const leaseContext = {
      tenantName,
      lotLabel: `${lease.lot.building.name} — Lot ${lease.lot.number}`,
      currentRentHT: lease.currentRentHT,
      managementFeeValue: lease.managementFeeValue ?? 0,
      managementFeeType: lease.managementFeeType ?? "POURCENTAGE",
    };

    // Determine MIME type from the storage path
    const mimeType = storagePath.toLowerCase().endsWith(".pdf") ? "application/pdf" : "image/jpeg";

    // Call AI analysis
    const aiQuotaError = await consumeAiQuota(societyId);
    if (aiQuotaError) return { success: false, error: aiQuotaError };
    const aiResult = await analyzeManagementReport(fileBuffer, mimeType, leaseContext);

    // Création du compte rendu. Les colonnes sont obligatoires : une date ou
    // un montant absent (ou illisible) de la lecture garde une valeur de
    // remplacement (jour du traitement, 0) mais reste « inconnu »
    // (`aiRawResponse` porte null) et bloque la confirmation tant que
    // l'utilisateur ne l'a pas saisi (A575, `management-report-completeness.ts`).
    // Jour du traitement à Paris (jamais affiché : « Non lu » à l'écran).
    const today = getParisDateParts(new Date());
    const placeholderDay = new Date(Date.UTC(today.year, today.month - 1, today.day));
    const report = await prisma.managementReport.create({
      data: {
        societyId,
        leaseId,
        periodStart: parseReportDate(aiResult.periodStart) ?? placeholderDay,
        periodEnd: parseReportDate(aiResult.periodEnd) ?? placeholderDay,
        grossRent: parseReportAmount(aiResult.grossRent) ?? 0,
        chargesAmount: parseReportAmount(aiResult.chargesAmount),
        feeAmountHT: parseReportAmount(aiResult.feeAmountHT) ?? 0,
        feeAmountTTC: parseReportAmount(aiResult.feeAmountTTC) ?? 0,
        netTransfer: parseReportAmount(aiResult.netTransfer) ?? 0,
        reportFileUrl: storageViewUrl(storagePath),
        reportFileStoragePath: storagePath,
        aiAnalyzed: true,
        aiRawResponse: aiResult as unknown as Prisma.InputJsonValue,
        aiConfidence: aiResult.confidence,
      },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "ManagementReport",
      entityId: report.id,
      details: { leaseId, aiAnalyzed: true, aiConfidence: aiResult.confidence },
    });

    revalidatePath(`/baux/${leaseId}`);

    return { success: true, data: { id: report.id, report, missingFields: missingManagementReportFields(report) } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifie" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[uploadAndAnalyzeReport]", error);
    return { success: false, error: "Erreur lors de l'analyse du compte rendu de gestion" };
  }
}

// ---------------------------------------------------------------------------
// 4. confirmManagementReport
// ---------------------------------------------------------------------------

export async function confirmManagementReport(
  societyId: string,
  reportId: string
): Promise<ActionResult<{ invoiceId: string; paymentId: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

    // Lecture préalable (société, bail, refus rapide). Elle ne vaut pas
    // autorisation : deux sessions peuvent lire le même compte rendu non
    // rapproché (A573) — la réservation conditionnelle ci-dessous tranche.
    const found = await prisma.managementReport.findFirst({
      where: { id: reportId, societyId },
      select: { id: true, leaseId: true, isReconciled: true },
    });
    if (!found) return { success: false, error: NOT_FOUND };
    if (found.isReconciled) return { success: false, error: ALREADY_RECONCILED };
    const leaseId = found.leaseId;

    const result = await prisma.$transaction(async (tx) => {
      // 1. Verrou du bail (FOR NO KEY UPDATE, ordre parent → enfant) : un
      //    avenant (FOR UPDATE) ou un transfert immédiat (mise à jour du bail)
      //    simultané attend la fin de la confirmation. Un transfert programmé
      //    n'écrit que l'historique des titulaires et n'attend pas : sa ligne
      //    est prise en compte si elle est validée avant la relecture (3).
      const lockedLease = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "Lease" WHERE "id" = ${leaseId} AND "societyId" = ${societyId} FOR NO KEY UPDATE`;
      if (!lockedLease || lockedLease.length === 0) throw new ManagementReportRefusal("Bail introuvable");

      // 2. Réservation du compte rendu AVANT toute numérotation (A573) :
      //    mise à jour conditionnelle ; une confirmation concurrente attend le
      //    verrou de ligne puis ne trouve plus de ligne non rapprochée.
      const reserved = await tx.managementReport.updateMany({
        where: { id: reportId, societyId, isReconciled: false },
        data: { isReconciled: true, reconciledAt: new Date() },
      });
      if (reserved.count === 0) {
        // Rapproché par une autre session, ou supprimé depuis la lecture préalable.
        const still = await tx.managementReport.findFirst({
          where: { id: reportId, societyId },
          select: { isReconciled: true },
        });
        throw new ManagementReportRefusal(still ? ALREADY_RECONCILED : GONE);
      }

      // 3. Relecture sous verrou : montants et dates éventuellement saisis
      //    entre-temps, historique du bail.
      const report = await tx.managementReport.findFirst({
        where: { id: reportId, societyId },
        include: {
          lease: {
            select: {
              tenantId: true,
              vatRate: true,
              lot: { select: { id: true, number: true } },
              tenantHistories: tenantHistoriesSelect,
              amendments: {
                where: { amendmentType: "AVENANT_LOT" },
                select: { effectiveDate: true, createdAt: true, otherChanges: true },
              },
            },
          },
        },
      });
      if (!report) throw new ManagementReportRefusal(NOT_FOUND);

      // 4. Champs inconnus, dates incohérentes, virement nul (A575).
      const blocking = managementReportBlockingReason(report);
      if (blocking) throw new ManagementReportRefusal(blocking);

      // 5. Titulaire et lot de la période du compte rendu, jamais ceux
      //    d'aujourd'hui (A574, `lease-state-at.ts`).
      const holders = holdersForPeriod(report.lease, report.periodStart, report.periodEnd);
      if (holders.length > 1) {
        const change = holders[1]!.start.toLocaleDateString("fr-FR", { timeZone: "Europe/Paris" });
        throw new ManagementReportRefusal(
          `La période du compte rendu couvre plusieurs titulaires du bail (changement au ${change}) : ` +
            "sa confirmation n'est pas encore possible dans l'application. Vous pouvez le supprimer depuis l'historique."
        );
      }
      const tenantId = holders[0]?.tenantId ?? report.lease.tenantId;
      const currentLot = report.lease.lot;
      const lotAmendments = report.lease.amendments ?? [];
      // Lot principal au début de la période et à chaque date d'effet d'un
      // avenant dans la période : un aller-retour A → B → A est détecté.
      const lotIdStart = primaryLotIdAt(currentLot.id, lotAmendments, report.periodStart);
      const startTime = report.periodStart.getTime();
      const endTime = report.periodEnd.getTime();
      const lotIdsInPeriod = new Set<string>([lotIdStart]);
      for (const amendment of lotAmendments) {
        const t = amendment.effectiveDate.getTime();
        if (t > startTime && t <= endTime) {
          lotIdsInPeriod.add(primaryLotIdAt(currentLot.id, lotAmendments, amendment.effectiveDate));
        }
      }
      if (lotIdsInPeriod.size > 1) {
        throw new ManagementReportRefusal(
          "Le lot principal du bail a changé pendant la période du compte rendu : " +
            "sa confirmation n'est pas encore possible dans l'application. Vous pouvez le supprimer depuis l'historique."
        );
      }
      let lotNumber = currentLot.number;
      if (lotIdStart !== currentLot.id) {
        const lotAtPeriod = await tx.lot.findFirst({
          where: { id: lotIdStart, building: { societyId } },
          select: { number: true },
        });
        if (!lotAtPeriod) throw new ManagementReportRefusal("Lot du bail sur la période introuvable");
        lotNumber = lotAtPeriod.number;
      }

      const periodLabel = formatPeriodLabel(report.periodStart, report.periodEnd);
      const vatRate = report.lease.vatRate ?? 20;
      // TVA des honoraires de gestion (TTC - HT)
      const managementFeeVAT = report.feeAmountTTC - report.feeAmountHT;

      const invoiceNumber = await getNextInvoiceNumber(societyId, tx);

      // Build invoice lines
      const lines: {
        label: string;
        quantity: number;
        unitPrice: number;
        vatRate: number;
        totalHT: number;
        totalVAT: number;
        totalTTC: number;
      }[] = [];

      // Rent line
      const rentHT = report.grossRent;
      const rentVAT = rentHT * (vatRate / 100);
      const rentTTC = rentHT + rentVAT;
      lines.push({
        label: `Loyer ${lotNumber} - ${periodLabel}`,
        quantity: 1,
        unitPrice: rentHT,
        vatRate,
        totalHT: rentHT,
        totalVAT: rentVAT,
        totalTTC: rentTTC,
      });

      // Charges line (if applicable)
      if (report.chargesAmount && report.chargesAmount > 0) {
        const chargesHT = report.chargesAmount;
        const chargesVAT = chargesHT * (vatRate / 100);
        const chargesTTC = chargesHT + chargesVAT;
        lines.push({
          label: `Charges ${lotNumber} - ${periodLabel}`,
          quantity: 1,
          unitPrice: chargesHT,
          vatRate,
          totalHT: chargesHT,
          totalVAT: chargesVAT,
          totalTTC: chargesTTC,
        });
      }

      // Arrondi au centime par ligne, totaux = somme des lignes (règle unique A287).
      const roundedLines = roundInvoiceLines(lines);
      lines.splice(0, lines.length, ...roundedLines.lines);
      const { totalHT, totalVAT, totalTTC } = roundedLines.totals;

      // Create the invoice
      const invoice = await tx.invoice.create({
        data: {
          societyId,
          leaseId,
          tenantId,
          invoiceNumber,
          invoiceType: "APPEL_LOYER",
          status: "PAYE",
          issueDate: new Date(),
          dueDate: new Date(),
          periodStart: report.periodStart,
          periodEnd: report.periodEnd,
          totalHT,
          totalVAT,
          totalTTC,
          isThirdPartyManaged: true,
          managementFeeHT: report.feeAmountHT,
          managementFeeVAT,
          managementFeeTTC: report.feeAmountTTC,
          expectedNetAmount: report.netTransfer,
          lines: { create: lines },
        },
      });

      // Create the payment (net amount transferred by agency)
      const payment = await tx.payment.create({
        data: {
          invoiceId: invoice.id,
          amount: report.netTransfer,
          paidAt: new Date(),
          method: "Virement agence",
          reference: `CRG ${periodLabel}`,
        },
      });

      // 6. Référence du règlement sur le compte rendu (déjà réservé).
      await tx.managementReport.update({
        where: { id: reportId },
        data: { reconciledPaymentId: payment.id },
      });

      return { invoiceId: invoice.id, paymentId: payment.id, netTransfer: report.netTransfer };
    });

    // 6. Audit log
    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "ManagementReport",
      entityId: reportId,
      details: {
        action: "confirm",
        invoiceId: result.invoiceId,
        paymentId: result.paymentId,
        netTransfer: result.netTransfer,
      },
    });

    // Webhooks (API publique) : facture émise directement réglée par l'agence.
    await emitInvoiceEvents(societyId, "invoice.created", [result.invoiceId]);
    await emitPaymentOutcome(societyId, { paymentIds: [result.paymentId], paidInvoiceIds: [result.invoiceId] });

    revalidatePath(`/baux/${leaseId}`);
    revalidatePath("/facturation");
    revalidateSocietyAnalytics(societyId);

    return { success: true, data: { invoiceId: result.invoiceId, paymentId: result.paymentId } };
  } catch (error) {
    if (error instanceof ManagementReportRefusal) return { success: false, error: error.message };
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifie" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[confirmManagementReport]", error);
    return { success: false, error: "Erreur lors de la confirmation du compte rendu de gestion" };
  }
}

// ---------------------------------------------------------------------------
// 4 bis. completeManagementReport — saisie des champs avant confirmation (A575)
// ---------------------------------------------------------------------------

export async function completeManagementReport(
  societyId: string,
  reportId: string,
  input: unknown
): Promise<ActionResult<{ report: unknown; missingFields: ManagementReportRequiredField[] }>> {
  try {
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

    const parsed = completeManagementReportSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e: { message: string }) => e.message).join(", "),
      };
    }
    const values = parsed.data;
    const provided = (Object.keys(values) as Array<keyof typeof values>).filter((k) => values[k] !== undefined);
    if (provided.length === 0) return { success: false, error: "Aucune valeur à enregistrer" };

    const updated = await prisma.$transaction(async (tx) => {
      // Même ligne que la confirmation : une saisie et une confirmation
      // simultanées s'exécutent l'une après l'autre.
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "ManagementReport" WHERE "id" = ${reportId} AND "societyId" = ${societyId} FOR NO KEY UPDATE`;
      if (!locked || locked.length === 0) throw new ManagementReportRefusal(NOT_FOUND);
      const current = await tx.managementReport.findFirst({ where: { id: reportId, societyId } });
      if (!current) throw new ManagementReportRefusal(NOT_FOUND);
      if (current.isReconciled) throw new ManagementReportRefusal(ALREADY_RECONCILED);

      const data: Prisma.ManagementReportUpdateInput = {};
      if (values.periodStart !== undefined) data.periodStart = parseReportDate(values.periodStart) ?? undefined;
      if (values.periodEnd !== undefined) data.periodEnd = parseReportDate(values.periodEnd) ?? undefined;
      if ((values.periodStart && !data.periodStart) || (values.periodEnd && !data.periodEnd)) {
        throw new ManagementReportRefusal("Date inexistante");
      }
      if (values.grossRent !== undefined) data.grossRent = values.grossRent;
      if (values.chargesAmount !== undefined) data.chargesAmount = values.chargesAmount;
      if (values.feeAmountHT !== undefined) data.feeAmountHT = values.feeAmountHT;
      if (values.feeAmountTTC !== undefined) data.feeAmountTTC = values.feeAmountTTC;
      if (values.netTransfer !== undefined) data.netTransfer = values.netTransfer;

      const start = (data.periodStart as Date | undefined) ?? current.periodStart;
      const end = (data.periodEnd as Date | undefined) ?? current.periodEnd;
      if (end.getTime() < start.getTime()) {
        throw new ManagementReportRefusal("La fin de période précède son début");
      }
      if (current.aiAnalyzed) {
        const required = provided.filter((k): k is ManagementReportRequiredField =>
          (MANAGEMENT_REPORT_REQUIRED_FIELDS as readonly string[]).includes(k)
        );
        data.aiRawResponse = withManualFields(current.aiRawResponse, required) as Prisma.InputJsonValue;
      }
      return tx.managementReport.update({ where: { id: reportId }, data });
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "ManagementReport",
      entityId: reportId,
      details: { action: "complete", fields: provided },
    });

    revalidatePath(`/baux/${updated.leaseId}`);

    return { success: true, data: { report: updated, missingFields: missingManagementReportFields(updated) } };
  } catch (error) {
    if (error instanceof ManagementReportRefusal) return { success: false, error: error.message };
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifie" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[completeManagementReport]", error);
    return { success: false, error: "Erreur lors de l'enregistrement du compte rendu de gestion" };
  }
}

// ---------------------------------------------------------------------------
// 5. createManualReport
// ---------------------------------------------------------------------------

export async function createManualReport(
  societyId: string,
  input: unknown
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

    const parsed = createManagementReportSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e: { message: string }) => e.message).join(", "),
      };
    }

    // Verify the lease belongs to this society and is third-party managed
    const lease = await prisma.lease.findFirst({
      where: { id: parsed.data.leaseId, societyId },
    });
    if (!lease) return { success: false, error: "Bail introuvable" };
    if (!lease.isThirdPartyManaged) {
      return { success: false, error: "Ce bail n'est pas en gestion tiers" };
    }

    const report = await prisma.managementReport.create({
      data: {
        societyId,
        leaseId: parsed.data.leaseId,
        periodStart: new Date(parsed.data.periodStart),
        periodEnd: new Date(parsed.data.periodEnd),
        grossRent: parsed.data.grossRent,
        chargesAmount: parsed.data.chargesAmount ?? null,
        feeAmountHT: parsed.data.feeAmountHT,
        feeAmountTTC: parsed.data.feeAmountTTC,
        netTransfer: parsed.data.netTransfer,
        aiAnalyzed: false,
        notes: parsed.data.notes ?? null,
      },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "ManagementReport",
      entityId: report.id,
      details: { leaseId: parsed.data.leaseId, aiAnalyzed: false },
    });

    revalidatePath(`/baux/${parsed.data.leaseId}`);

    return { success: true, data: { id: report.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifie" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[createManualReport]", error);
    return { success: false, error: "Erreur lors de la creation du compte rendu de gestion" };
  }
}

// ---------------------------------------------------------------------------
// 6. deleteManagementReport
// ---------------------------------------------------------------------------

export async function deleteManagementReport(
  societyId: string,
  reportId: string
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

    const report = await prisma.managementReport.findFirst({
      where: { id: reportId, societyId },
    });

    if (!report) return { success: false, error: NOT_FOUND };

    if (report.isReconciled) {
      return { success: false, error: "Impossible de supprimer un compte rendu déjà rapproché" };
    }

    // La condition « non rapproché » est vérifiée à l'écriture (A576) : une
    // confirmation concurrente qui a réservé la ligne fait échouer la
    // suppression, même si la lecture ci-dessus l'a vue non rapprochée.
    const deleted = await prisma.managementReport.deleteMany({
      where: { id: reportId, societyId, isReconciled: false },
    });
    if (deleted.count === 0) {
      const still = await prisma.managementReport.findFirst({
        where: { id: reportId, societyId },
        select: { isReconciled: true },
      });
      return {
        success: false,
        error: still?.isReconciled ? "Impossible de supprimer un compte rendu déjà rapproché" : GONE,
      };
    }

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "DELETE",
      entity: "ManagementReport",
      entityId: reportId,
      details: { leaseId: report.leaseId },
    });

    revalidatePath(`/baux/${report.leaseId}`);

    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifie" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[deleteManagementReport]", error);
    return { success: false, error: "Erreur lors de la suppression du compte rendu de gestion" };
  }
}
