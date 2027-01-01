"use server";

import { verifyDocumentMagicBytes } from "@/lib/document-upload-security";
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
import { primaryLotIdAt, tenantHistoriesSelect } from "@/lib/lease-state-at";
import { splitManagementReport, type ReportShare } from "@/lib/management-report-split";
import { getParisDateParts } from "@/lib/paris-date";
import { fiscalYearCoversDateWhere, formatAccountingDate } from "@/lib/accounting-dates";
import {
  createAgencyCollectionJournalEntry,
  createCustomerInvoiceJournalEntry,
  InvoiceJournalEntryError,
} from "@/lib/accounting-automation";
import { ClosedFiscalYearError, NoOpenFiscalYearError } from "@/lib/accounting-period";
import {
  AGENCY_PAYMENT_METHOD,
  agencyFeeGap,
  agencyRetainedAmount,
  REPORT_PAYMENT_REFERENCE_PREFIX,
  toCents,
} from "@/lib/agency-payment";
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

/**
 * Exercice de la date comptable d'un compte rendu (début de la période : date
 * des règlements et des écritures de vente et d'encaissement par l'agence ;
 * la facture, elle, est datée du jour de la confirmation). Refus nommant l'exercice et la
 * date s'il n'existe pas ou s'il est clôturé ; null s'il est ouvert. Simple
 * lecture : l'exercice est verrouillé FOR SHARE plus loin, à chaque écriture
 * (`requireOpenFiscalYearIdForDate`).
 */
async function reportFiscalYearRefusal(
  tx: Pick<Prisma.TransactionClient, "fiscalYear">,
  societyId: string,
  documentDate: Date,
): Promise<string | null> {
  const date = formatAccountingDate(documentDate);
  const fiscalYear = await tx.fiscalYear.findFirst({
    where: { societyId, ...fiscalYearCoversDateWhere(documentDate) },
    select: { year: true, startDate: true, endDate: true, isClosed: true },
    orderBy: { startDate: "asc" },
  });
  if (!fiscalYear) {
    return `Confirmation impossible : aucun exercice comptable ne couvre le ${date}, début de la période du compte rendu et date de ses écritures comptables. Créez l'exercice ${getParisDateParts(documentDate).year} (ou celui qui couvre cette date) dans la comptabilité, puis confirmez à nouveau.`;
  }
  if (fiscalYear.isClosed) {
    return `Confirmation impossible : l'exercice ${fiscalYear.year} (du ${formatAccountingDate(fiscalYear.startDate)} au ${formatAccountingDate(fiscalYear.endDate)}), qui couvre le ${date}, début de la période du compte rendu, est clôturé : les écritures du compte rendu ne peuvent pas y être passées. Aucune facture n'a été créée.`;
  }
  return null;
}

function formatPeriodLabel(start: Date, end: Date): string {
  const fmt = (d: Date) =>
    d.toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
  return `${fmt(start)} - ${fmt(end)}`;
}


type ReportLeaseForLots = {
  lot: { id: string; number: string };
  amendments?: Array<{ effectiveDate: Date; createdAt: Date | null; otherChanges: unknown }> | null;
};

/**
 * Numéro du lot principal sur la période (A574) : lot au début de la période
 * puis à chaque date d'effet d'un avenant de lot dans la période. Plusieurs
 * lots (changement ou aller-retour A → B → A) : « A101 puis B202 » ; les
 * montants ne dépendent pas du lot, seul le libellé change.
 */
async function lotLabelForPeriod(
  tx: Prisma.TransactionClient,
  societyId: string,
  lease: ReportLeaseForLots,
  periodStart: Date,
  periodEnd: Date,
): Promise<string> {
  const currentLot = lease.lot;
  const amendments = lease.amendments ?? [];
  const sequence: string[] = [primaryLotIdAt(currentLot.id, amendments, periodStart)];
  const dates = amendments
    .map((a) => a.effectiveDate)
    .filter((d) => d.getTime() > periodStart.getTime() && d.getTime() <= periodEnd.getTime())
    .sort((a, b) => a.getTime() - b.getTime());
  for (const date of dates) {
    const lotId = primaryLotIdAt(currentLot.id, amendments, date);
    if (lotId !== sequence[sequence.length - 1]) sequence.push(lotId);
  }
  const others = [...new Set(sequence.filter((id) => id !== currentLot.id))];
  const numbers = new Map<string, string>([[currentLot.id, currentLot.number]]);
  if (others.length > 0) {
    const lots = await tx.lot.findMany({
      where: { id: { in: others }, building: { societyId } },
      select: { id: true, number: true },
    });
    for (const lot of lots) numbers.set(lot.id, lot.number);
  }
  return sequence
    .map((id) => {
      const number = numbers.get(id);
      if (!number) throw new ManagementReportRefusal("Lot du bail sur la période introuvable");
      return number;
    })
    .join(" puis ");
}

function round2(amount: number): number {
  return Math.round(amount * 100) / 100;
}

/**
 * Lignes d'une facture de compte rendu (loyer, charges s'il y en a), TVA du
 * bail, arrondies au centime par ligne ; totaux = somme des lignes (règle
 * unique A287). Partagé par la confirmation et la répartition annoncée.
 */
function reportInvoiceLines(share: ReportShare, vatRate: number, labelSuffix: string) {
  const lines: {
    label: string;
    quantity: number;
    unitPrice: number;
    vatRate: number;
    totalHT: number;
    totalVAT: number;
    totalTTC: number;
  }[] = [];
  const rentHT = share.grossRent;
  const rentVAT = rentHT * (vatRate / 100);
  lines.push({
    label: `Loyer ${labelSuffix}`,
    quantity: 1,
    unitPrice: rentHT,
    vatRate,
    totalHT: rentHT,
    totalVAT: rentVAT,
    totalTTC: rentHT + rentVAT,
  });
  if (share.chargesAmount && share.chargesAmount > 0) {
    const chargesHT = share.chargesAmount;
    const chargesVAT = chargesHT * (vatRate / 100);
    lines.push({
      label: `Charges ${labelSuffix}`,
      quantity: 1,
      unitPrice: chargesHT,
      vatRate,
      totalHT: chargesHT,
      totalVAT: chargesVAT,
      totalTTC: chargesHT + chargesVAT,
    });
  }
  return roundInvoiceLines(lines);
}

/**
 * Facture d'une part du compte rendu (toute la période, ou un segment d'un
 * titulaire) : statut PAYE (l'agence a encaissé le loyer). Deux règlements :
 * - le virement net s'il est positif (« Virement agence », rapprochable avec
 *   le relevé bancaire) ;
 * - la part retenue par l'agence (`collectedByAgency`, `agency-payment.ts`) :
 *   TTC − net, ou tout le TTC si le net est nul ou négatif. Le compte du
 *   locataire est ainsi soldé ; ce règlement n'entre dans aucun rapprochement
 *   bancaire ni aucune écriture d'encaissement de banque.
 * Écritures : vente, puis encaissement par l'agence (467), voir
 * `createAgencyCollectionJournalEntry`. `expectedNetAmount` porte le net
 * (≤ 0 possible : somme due à l'agence).
 */
async function createReportInvoice(
  tx: Prisma.TransactionClient,
  input: {
    societyId: string;
    leaseId: string;
    share: ReportShare;
    split: boolean;
    lotNumber: string;
    periodLabel: string;
    vatRate: number;
    /** Début de la période du compte rendu : date des règlements et des écritures. */
    documentDate: Date;
  },
): Promise<{ invoiceId: string; paymentId: string | null; agencyPaymentId: string | null }> {
  const { societyId, leaseId, share, split, lotNumber, periodLabel, vatRate, documentDate } = input;
  const dayFmt = (d: Date) => d.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit", timeZone: "UTC" });
  const partLabel = split
    ? ` (part du ${dayFmt(share.start)} au ${dayFmt(share.end)}, ${share.days}/${share.totalDays} jours)`
    : "";

  const rounded = reportInvoiceLines(share, vatRate, `${lotNumber} - ${periodLabel}${partLabel}`);
  const { totalHT, totalVAT, totalTTC } = rounded.totals;
  // Arrondis (répartition, TVA par ligne) : TTC de la facture et net +
  // honoraires du relevé peuvent différer d'un centime. Décision de
  // l'utilisateur « Sur le net » : le net attendu absorbe ce centime, les
  // honoraires et leur TVA restent ceux du relevé de l'agence ; le 467 revient
  // à zéro (le rapprochement du virement réel, à un centime du net, est toléré
  // et le centime passe en écart d'arrondi, `createBankJournalEntryForTransaction`).
  // Au-delà d'un centime, l'écart est réel (annoncé avant confirmation) et
  // reste au 467.
  const roundingGap = toCents(totalTTC) - toCents(share.netTransfer) - toCents(share.feeAmountTTC);
  const adjustedNetCents = toCents(share.netTransfer) + roundingGap;
  const netTransfer = share.netTransfer > 0 && Math.abs(roundingGap) === 1 && adjustedNetCents > 0
    ? adjustedNetCents / 100
    : share.netTransfer;
  const feeAmountTTC = share.feeAmountTTC;

  const invoiceNumber = await getNextInvoiceNumber(societyId, tx);
  // Date prise après l'attribution du numéro : la ligne de la séquence reste
  // verrouillée jusqu'à la fin de la transaction, la confirmation suivante
  // reçoit donc un numéro plus grand et une date postérieure ou égale.
  const issuedAt = new Date();
  const invoice = await tx.invoice.create({
    data: {
      societyId,
      leaseId,
      tenantId: share.tenantId,
      invoiceNumber,
      invoiceType: "APPEL_LOYER",
      status: "PAYE",
      // Facture datée du jour de la confirmation et numérotée dans la suite
      // courante (art. 242 nonies A, 6° et 7°, annexe II du CGI) ; la période
      // du compte rendu (periodStart à periodEnd) est sa date d'opération (10°),
      // imprimée sur la facture.
      issueDate: issuedAt,
      dueDate: issuedAt,
      periodStart: share.start,
      periodEnd: share.end,
      totalHT,
      totalVAT,
      totalTTC,
      isThirdPartyManaged: true,
      managementFeeHT: share.feeAmountHT,
      managementFeeVAT: round2(feeAmountTTC - share.feeAmountHT),
      managementFeeTTC: feeAmountTTC,
      expectedNetAmount: netTransfer,
      lines: { create: rounded.lines },
    },
  });

  await tx.depositReservation.create({ data: { societyId, invoiceId: invoice.id, invoiceNumber, state: "READY" } });
  // Règlements (virement net et part de l'agence) datés du début de la
  // période : l'agence a encaissé le loyer pour cette période ; même date que
  // l'écriture d'encaissement par l'agence. Le virement reçu en banque garde
  // la date de l'opération bancaire (écriture du rapprochement).
  const paidAt = documentDate;
  const reference = `${REPORT_PAYMENT_REFERENCE_PREFIX}${periodLabel}`;
  let paymentId: string | null = null;
  if (netTransfer > 0) {
    const payment = await tx.payment.create({
      data: {
        invoiceId: invoice.id,
        amount: netTransfer,
        paidAt,
        method: "Virement agence",
        reference,
      },
    });
    paymentId = payment.id;
  }
  let agencyPaymentId: string | null = null;
  const retained = agencyRetainedAmount(totalTTC, netTransfer);
  if (retained > 0) {
    const agencyPayment = await tx.payment.create({
      data: {
        invoiceId: invoice.id,
        amount: retained,
        paidAt,
        method: AGENCY_PAYMENT_METHOD,
        reference,
        collectedByAgency: true,
      },
    });
    agencyPaymentId = agencyPayment.id;
  }
  // Écritures complètes : vente (411 / 706 / 44571), puis encaissement par
  // l'agence (467 / 411, et 622 / 467 sans virement à venir). Exercice
  // verrouillé FOR SHARE avant chaque écriture ; sans exercice ouvert, la
  // confirmation est refusée et annulée.
  await createCustomerInvoiceJournalEntry(tx, societyId, invoice.id, { entryDate: documentDate });
  await createAgencyCollectionJournalEntry(tx, societyId, invoice.id, {
    entryDate: documentDate,
    netTransfer,
    feeAmountTTC,
  });
  return { invoiceId: invoice.id, paymentId, agencyPaymentId };
}

// ---------------------------------------------------------------------------
// 1. getManagementReports
// ---------------------------------------------------------------------------

export async function getManagementReports(
  societyId: string,
  leaseId?: string
): Promise<ActionResult<{ reports: unknown[] }>> {
  try {
    await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "facturation", permission: "read" });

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
    await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "facturation", permission: "read" });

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
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "facturation", permission: "write" });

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
    const mimeType = storagePath.toLowerCase().endsWith(".pdf") ? "application/pdf" :
      storagePath.toLowerCase().endsWith(".png") ? "image/png" : "image/jpeg";
    if (!verifyDocumentMagicBytes(fileBuffer,mimeType)) return { success:false,error:"Format de compte rendu invalide" };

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
): Promise<ActionResult<{ invoiceId: string; paymentId: string | null; invoiceIds: string[]; paymentIds: string[] }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "facturation", permission: "write" });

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

      // 5. Titulaires et lot de la période du compte rendu, jamais ceux
      //    d'aujourd'hui (A574, `lease-state-at.ts`). Plusieurs titulaires :
      //    une facture par titulaire au prorata des jours (décision du
      //    17/12/2026, `management-report-split.ts`).
      // Règlements et écritures datés du début de la période du compte rendu :
      // l'exercice qui couvre cette date doit être ouvert. Contrôle avant
      // toute numérotation : un refus ne consomme aucun numéro.
      const fiscalYearRefusal = await reportFiscalYearRefusal(tx, societyId, report.periodStart);
      if (fiscalYearRefusal) throw new ManagementReportRefusal(fiscalYearRefusal);

      const shares = splitManagementReport(report.lease, report.periodStart, report.periodEnd, report);
      const lotNumber = await lotLabelForPeriod(tx, societyId, report.lease, report.periodStart, report.periodEnd);

      const periodLabel = formatPeriodLabel(report.periodStart, report.periodEnd);
      const vatRate = report.lease.vatRate ?? 20;
      const invoiceIds: string[] = [];
      const paymentIds: string[] = [];
      const agencyPaymentIds: string[] = [];
      for (const share of shares) {
        const { invoiceId, paymentId, agencyPaymentId } = await createReportInvoice(tx, {
          societyId,
          leaseId,
          share,
          split: shares.length > 1,
          lotNumber,
          periodLabel,
          vatRate,
          documentDate: report.periodStart,
        });
        invoiceIds.push(invoiceId);
        if (paymentId) paymentIds.push(paymentId);
        if (agencyPaymentId) agencyPaymentIds.push(agencyPaymentId);
      }

      // 6. Référence du règlement sur le compte rendu (déjà réservé) ; aucune
      //    référence quand le virement net est nul ou négatif (sans règlement).
      await tx.managementReport.update({
        where: { id: reportId },
        data: { reconciledPaymentId: paymentIds[0] ?? null },
      });

      return { invoiceIds, paymentIds, agencyPaymentIds, netTransfer: report.netTransfer, parts: shares.length };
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
        invoiceIds: result.invoiceIds,
        paymentIds: result.paymentIds,
        agencyPaymentIds: result.agencyPaymentIds ?? [],
        netTransfer: result.netTransfer,
        parts: result.parts,
        sansReglement: result.paymentIds.length === 0,
      },
    });

    // Webhooks (API publique) : factures émises directement réglées par
    // l'agence. Seuls les virements nets sont des règlements reçus : la part
    // retenue par l'agence n'est pas annoncée comme `payment.received`.
    await emitInvoiceEvents(societyId, "invoice.created", result.invoiceIds);
    await emitPaymentOutcome(societyId, { paymentIds: result.paymentIds, paidInvoiceIds: result.invoiceIds });

    revalidatePath(`/baux/${leaseId}`);
    revalidatePath("/facturation");
    revalidateSocietyAnalytics(societyId);

    return {
      success: true,
      data: {
        invoiceId: result.invoiceIds[0]!,
        paymentId: result.paymentIds[0] ?? null,
        invoiceIds: result.invoiceIds,
        paymentIds: result.paymentIds,
      },
    };
  } catch (error) {
    if (error instanceof ManagementReportRefusal) return { success: false, error: error.message };
    if (error instanceof NoOpenFiscalYearError || error instanceof ClosedFiscalYearError) {
      return {
        success: false,
        // Exercice clôturé ou supprimé entre le contrôle et l'écriture : les
        // écritures sont datées du début de la période du compte rendu.
        error: `Confirmation impossible : ${error.message}`,
      };
    }
    if (error instanceof InvoiceJournalEntryError) return { success: false, error: error.message };
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifie" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[confirmManagementReport]", error);
    return { success: false, error: "Erreur lors de la confirmation du compte rendu de gestion" };
  }
}

// ---------------------------------------------------------------------------
// 4 ter. getManagementReportSplit — répartition annoncée avant confirmation
// ---------------------------------------------------------------------------

export type ManagementReportSplitPart = {
  tenantName: string;
  start: string;
  end: string;
  days: number;
  totalDays: number;
  grossRent: number;
  feeAmountTTC: number;
  netTransfer: number;
};

/**
 * Parts par titulaire que la confirmation créerait (même calcul,
 * `splitManagementReport`) : une seule part si la période n'a qu'un titulaire.
 */
export async function getManagementReportSplit(
  societyId: string,
  reportId: string
): Promise<ActionResult<{ parts: ManagementReportSplitPart[]; feeGap: number | null }>> {
  try {
    await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "facturation", permission: "read" });
    const report = await prisma.managementReport.findFirst({
      where: { id: reportId, societyId },
      include: { lease: { select: { tenantId: true, vatRate: true, tenantHistories: tenantHistoriesSelect } } },
    });
    if (!report) return { success: false, error: GONE };
    const shares = splitManagementReport(report.lease, report.periodStart, report.periodEnd, report);
    const tenants = await prisma.tenant.findMany({
      where: { id: { in: [...new Set(shares.map((s) => s.tenantId))] }, societyId },
      select: { id: true, entityType: true, companyName: true, firstName: true, lastName: true },
    });
    const nameOf = (id: string) => {
      const t = tenants.find((x) => x.id === id);
      if (!t) return "Titulaire";
      return t.entityType === "PERSONNE_MORALE"
        ? (t.companyName ?? "Titulaire")
        : `${t.firstName ?? ""} ${t.lastName ?? ""}`.trim() || "Titulaire";
    };
    // Part gardée par l'agence (TTC − net) comparée à ses honoraires TTC :
    // un écart (TVA ajoutée à un loyer déjà TTC, autre retenue) serait soldé
    // sans bruit par le règlement agence — l'écran l'annonce avant confirmation.
    const vatRate = report.lease.vatRate ?? 20;
    const feeGap = agencyFeeGap(
      shares.map((s) => ({
        totalTTC: reportInvoiceLines(s, vatRate, "").totals.totalTTC,
        netTransfer: s.netTransfer,
        feeAmountTTC: s.feeAmountTTC,
      })),
    );
    return {
      success: true,
      data: {
        feeGap,
        parts: shares.map((s) => ({
          tenantName: nameOf(s.tenantId),
          start: s.start.toISOString(),
          end: s.end.toISOString(),
          days: s.days,
          totalDays: s.totalDays,
          grossRent: s.grossRent,
          feeAmountTTC: s.feeAmountTTC,
          netTransfer: s.netTransfer,
        })),
      },
    };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: "Non authentifie" };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[getManagementReportSplit]", error);
    return { success: false, error: "Erreur lors du calcul de la répartition du compte rendu" };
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
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "facturation", permission: "write" });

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
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "facturation", permission: "write" });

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
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "facturation", permission: "delete" });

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
