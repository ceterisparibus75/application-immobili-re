"use server";
import { emissionClearance, HOLD } from "@/lib/invoice-clearance";
import { ChargeIssueError, checkChargeDraft } from "@/lib/charge-preflight";
import { BANK_TEXT_ERROR, unsafeInvoiceText } from "@/lib/bank-coordinates-detection";


import {
  computeCreditNoteSurplus,
  creditNoteSignError,
  creditNoteSurplusMessage,
  hasCreditNoteSurplus,
  type CreditNoteSurplus,
} from "@/lib/credit-note-guards";
import { invoiceOutstanding } from "@/lib/invoice-outstanding";
import { toCents } from "@/lib/money-cents";
import { INVOICE_REMAINING_DUE_SELECT, UNPAID_EPSILON, isInvoiceOverdue } from "@/lib/invoice-unpaid";
import { invoiceRentRefusal, RentIssueError } from "@/lib/rent-issue-check";
import { findBlockingRentCall, lockLeaseRentCalls, RENT_CALL_GUARD_SELECT, rentCallDuplicateMessage, rentCallGuardWhere } from "@/lib/rent-call-guard";
import { prisma } from "@/lib/prisma";
import { reportError } from "@/lib/non-blocking-log";
import { pendingDocument } from "@/lib/invoice-mail-scope";
import { lockInvoices, PaymentConflictError } from "@/lib/payment-locks";
import { ForbiddenError } from "@/lib/permissions";
import { createAuditLog } from "@/lib/audit";
import {
  recordPaymentSchema,
  updateInvoiceNoteSchema,
  updateDraftInvoiceSchema,
  type RecordPaymentInput,
  type UpdateDraftInvoiceInput,
} from "@/validations/invoice";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/actions/society";
import type { InvoiceStatus, Prisma } from "@/generated/prisma/client";
import { sendInvoiceEmail } from "@/lib/email";
import {
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import {
  createCustomerInvoiceJournalEntry,
  createCustomerPaymentJournalEntry,
  InvoiceJournalEntryError,
} from "@/lib/accounting-automation";
import { settleAgencyShare } from "@/lib/agency-settlement";
import { JournalBalanceError } from "@/lib/journal-balance";
import {
  ClosedFiscalYearError,
  NoOpenFiscalYearError,
} from "@/lib/accounting-period";
import { runAfterResponse } from "@/lib/after-response";
import { computeLines, getNextInvoiceNumber, getNextCreditNoteNumber } from "./invoice-shared";
import { invoiceTotalsFromLines } from "@/lib/invoice-rounding";
import { generateAndSendQuittance } from "@/lib/quittance";
import { AGENCY_QUITTANCE_REFUSAL } from "@/lib/agency-payment";
import { consumeEmailQuota } from "@/lib/email-quota";
import { revalidateSocietyAnalytics } from "@/lib/revalidate-analytics";
import { becamePaid, emitInvoiceEvents, emitPaymentOutcome } from "@/lib/webhooks/business-events";

// Numéro alloué à la validation, pas à la création du brouillon.

export async function recordPayment(
  societyId: string,
  input: RecordPaymentInput,
  expectedCents?: number,
  displayedBalanceCents?: number,
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "facturation", permission: "write" });

    const parsed = recordPaymentSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e: { message: string }) => e.message).join(", "),
      };
    }

    // Paiement, écriture d'encaissement et statut de la facture dans une seule
    // transaction (anomalie A04, 17/12/2026) : si l'écriture comptable échoue
    // (exercice clôturé ou absent), rien n'est enregistré et un nouvel essai ne
    // crée pas de second paiement. La facture est verrouillée pendant l'opération.
    const paidAt = new Date(parsed.data.paidAt);
    let recorded: { paymentId: string; newStatus: InvoiceStatus; previousStatus: InvoiceStatus; tenantId: string | null; invoiceType: string };
    try {
      recorded = await prisma.$transaction(async (tx) => {
        await lockInvoices(tx, [parsed.data.invoiceId]);
        const invoice = await tx.invoice.findFirst({
          where: { id: parsed.data.invoiceId, societyId },
          include: { payments: true, creditNotes: INVOICE_REMAINING_DUE_SELECT.creditNotes },
        });
        if (!invoice) throw new PaymentConflictError("Facture introuvable");
        if (["BROUILLON", "ANNULEE"].includes(invoice.status)) {
          throw new PaymentConflictError("Impossible d'enregistrer un paiement sur une facture en brouillon ou annulée");
        }
        // Une quittance est un reçu : le paiement s'enregistre sur l'appel de loyer qu'elle constate (15/12/2026).
        if (invoice.invoiceType === "QUITTANCE") {
          throw new PaymentConflictError("Une quittance ne reçoit pas de paiement : enregistrez-le sur l'appel de loyer correspondant");
        }

        // Sur la fiche, le solde affiché est celui du locataire. La file
        // conserve son contrôle plus strict sur le net et l'échéance.
        if (invoice.status === "PAYE" || (displayedBalanceCents !== undefined &&
            toCents(invoiceOutstanding(invoice, { basis: "locataire" })) !== displayedBalanceCents)) {
          throw new PaymentConflictError("Le solde a changé ou la facture est soldée. Actualisez la fiche et vérifiez les règlements avant de poursuivre.");
        }
        if (expectedCents !== undefined) {
          if (!isInvoiceOverdue(invoice, new Date()) || invoice.status === "LITIGIEUX" ||
              toCents(invoiceOutstanding(invoice)) !== expectedCents || toCents(parsed.data.amount) > expectedCents ||
              toCents(parsed.data.amount) / 100 !== parsed.data.amount) {
            throw new PaymentConflictError("Vérifiez le montant et le reste dû actualisé avant d’enregistrer ce paiement.");
          }
        }
        const payment = await tx.payment.create({
          data: {
            invoiceId: parsed.data.invoiceId,
            amount: parsed.data.amount,
            paidAt,
            method: parsed.data.method ?? null,
            reference: parsed.data.reference ?? null,
            notes: parsed.data.notes ?? null,
          },
        });
        await createCustomerPaymentJournalEntry(tx, societyId, payment.id);

        const remaining = invoiceOutstanding({
          ...invoice,
          payments: [...invoice.payments, { amount: parsed.data.amount }],
        });
        const newStatus: InvoiceStatus = remaining <= UNPAID_EPSILON ? "PAYE" : "PARTIELLEMENT_PAYE";

        await tx.invoice.update({
          where: { id: parsed.data.invoiceId },
          data: { status: newStatus },
        });
        // Facture en gestion de tiers soldée par le net saisi à la main : part
        // gardée par l'agence enregistrée (règlement agence) avec son écriture
        // d'honoraires contre le 411 (`settleAgencyShare`), le net ayant sa
        // propre écriture 512 / 411.
        if (newStatus === "PAYE" && invoice.isThirdPartyManaged) {
          await settleAgencyShare(tx, societyId, parsed.data.invoiceId, paidAt);
        }
        return { paymentId: payment.id, newStatus, previousStatus: invoice.status, tenantId: invoice.tenantId, invoiceType: invoice.invoiceType };
      });
    } catch (error) {
      if (error instanceof PaymentConflictError) return { success: false, error: error.message };
      if (error instanceof ClosedFiscalYearError) {
        return {
          success: false,
          error: `L'exercice comptable du ${paidAt.toLocaleDateString("fr-FR", { timeZone: "Europe/Paris" })} est clôturé : le paiement n'a pas été enregistré.`,
        };
      }
      if (error instanceof NoOpenFiscalYearError) {
        return { success: false, error: `${error.message} Le paiement n'a pas été enregistré.` };
      }
      throw error;
    }
    const { newStatus } = recorded;
    const invoice = { tenantId: recorded.tenantId, invoiceType: recorded.invoiceType };
    const payment = { id: recorded.paymentId };

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Invoice",
      entityId: parsed.data.invoiceId,
      details: { paymentAmount: parsed.data.amount, newStatus },
    });

    // Webhooks (API publique) : après la transaction réussie, transition constatée sous verrou.
    await emitPaymentOutcome(societyId, {
      paymentIds: [recorded.paymentId],
      paidInvoiceIds: becamePaid(recorded.previousStatus, newStatus) ? [parsed.data.invoiceId] : [],
    });

    revalidatePath("/facturation");
    revalidatePath(`/facturation/${parsed.data.invoiceId}`);
    revalidatePath("/locataires");
    revalidateSocietyAnalytics(societyId);
    if (invoice.tenantId) {
      revalidatePath(`/locataires/${invoice.tenantId}`);
    }

    if (newStatus === "PAYE" && invoice.invoiceType === "APPEL_LOYER") {
      runAfterResponse("recordPayment.quittance", () =>
        generateAndSendQuittance(societyId, parsed.data.invoiceId, paidAt, context.userId)
      );
    }

    return { success: true, data: { id: payment.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    if (error instanceof NoOpenFiscalYearError) return { success: false, error: error.message };
    if (error instanceof ClosedFiscalYearError) return { success: false, error: error.message };
    console.error("[recordPayment]", error);
    return { success: false, error: "Erreur lors de l'enregistrement du paiement" };
  }
}

/** Date du règlement qui a soldé l'appel de loyer (dernier paiement). */
function settlementDate(payments: { paidAt: Date }[]): Date {
  return payments.reduce<Date>(
    (latest, p) => (p.paidAt > latest ? p.paidAt : latest),
    payments[0]?.paidAt ?? new Date()
  );
}

/**
 * Rattrapage manuel : génère et envoie la quittance d'un appel de loyer payé
 * qui n'en a pas (création auto interrompue, ancien flux de rapprochement…).
 * Idempotent : si une quittance existe déjà pour la période, elle est renvoyée.
 */
export async function generateQuittanceForPaidInvoice(
  societyId: string,
  invoiceId: string
): Promise<ActionResult<{ quittanceId: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "facturation", permission: "write" });

    const invoice = await prisma.invoice.findFirst({
      where: { id: invoiceId, societyId },
      select: {
        id: true,
        invoiceType: true,
        status: true,
        payments: { select: { paidAt: true, collectedByAgency: true } },
      },
    });
    if (!invoice) return { success: false, error: "Facture introuvable" };
    if (invoice.invoiceType !== "APPEL_LOYER") {
      return { success: false, error: "Seuls les appels de loyer génèrent des quittances" };
    }
    if (invoice.status !== "PAYE") {
      return { success: false, error: "La quittance ne peut être émise que pour un loyer entièrement payé" };
    }
    if (invoice.payments.some((p) => p.collectedByAgency)) {
      return { success: false, error: AGENCY_QUITTANCE_REFUSAL };
    }

    const result = await generateAndSendQuittance(societyId, invoice.id, settlementDate(invoice.payments), context.userId);
    if (!result.success || !result.data) return result;

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "Invoice",
      entityId: result.data.quittanceId,
      details: { event: "MANUAL_QUITTANCE_GENERATION", sourceInvoiceId: invoice.id },
    });

    revalidatePath(`/facturation/${invoice.id}`);
    return result;
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[generateQuittanceForPaidInvoice]", error);
    return { success: false, error: "Erreur lors de la génération de la quittance" };
  }
}

/** Nombre max de quittances rattrapées par appel (PDF + email ≈ 2-4 s chacune). */
const MISSING_QUITTANCES_BATCH = 15;

/**
 * Rattrapage en masse : génère et envoie les quittances manquantes de tous les
 * appels de loyer payés de la société, par lots de MISSING_QUITTANCES_BATCH.
 */
export async function generateMissingQuittances(
  societyId: string
): Promise<ActionResult<{ generated: number; failed: number; remaining: number; repaired?: number; duplicates?: number; deferred?: number }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "facturation", permission: "write" });

    const [paidRentCalls, quittances] = await Promise.all([
      prisma.invoice.findMany({
        // Loyers encaissés par l'agence exclus : la quittance relève de l'agence.
        where: {
          societyId,
          invoiceType: "APPEL_LOYER",
          status: "PAYE",
          AND: [
            { payments: { some: { amount: { gt: 0 } } } },
            { payments: { none: { collectedByAgency: true } } },
          ],
        },
        select: {
          id: true,
          tenantId: true,
          leaseId: true,
          periodStart: true,
          periodEnd: true,
          payments: { select: { paidAt: true } },
        },
        orderBy: [{ periodStart: "asc" }, { createdAt: "asc" }],
      }),
      prisma.invoice.findMany({
        where: { societyId, invoiceType: "QUITTANCE", status: { notIn: ["BROUILLON", "ANNULEE"] } },
        select: {
          id: true, tenantId: true, leaseId: true, periodStart: true, periodEnd: true,
          status: true, fileUrl: true, sentAt: true, resendEmailId: true, updatedAt: true,
        },
        orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
      }),
    ]);

    // Une seule société dans les deux lectures. Ne jamais trancher entre deux reçus.
    const periodKey = (row: Pick<typeof quittances[number], "tenantId" | "leaseId" | "periodStart" | "periodEnd">) =>
      JSON.stringify([societyId, row.tenantId, row.leaseId, row.periodStart, row.periodEnd]);
    const covered = new Map<string, number>();
    for (const q of quittances) covered.set(periodKey(q), (covered.get(periodKey(q)) ?? 0) + 1);
    const duplicates = [...covered.values()].filter(n => n > 1).length;
    const calls = new Map<string, typeof paidRentCalls[number] | null>();
    for (const inv of paidRentCalls) calls.set(periodKey(inv), calls.has(periodKey(inv)) ? null : inv);
    const missing = paidRentCalls.filter(inv => !covered.has(periodKey(inv)));
    const repairs = quittances.flatMap(q => {
      const inv = calls.get(periodKey(q));
      return inv && q.leaseId && q.periodStart && q.periodEnd && covered.get(periodKey(q)) === 1 &&
        q.status === "PAYE" && q.fileUrl === null && !q.sentAt && !q.resendEmailId &&
        q.updatedAt.getTime() < Date.now() - 15 * 60_000 ? [{ inv, id: q.id }] : [];
    });
    const retry = repairs.slice(0, 3);
    const batch = missing.slice(0, MISSING_QUITTANCES_BATCH - retry.length);
    let repaired = 0;
    let deferred = 0;
    for (const { inv, id } of retry) {
      const result = await generateAndSendQuittance(societyId, inv.id, settlementDate(inv.payments), context.userId, id);
      if (result.success) repaired++;
      else deferred++;
    }
    const checks = { ...(duplicates && { duplicates }), ...(repaired && { repaired }), ...(deferred && { deferred }) };
    let generated = 0;
    let failed = 0;
    // Séquentiel : getNextReceiptNumber() alloue les numéros dans l'ordre.
    for (const inv of batch) {
      const result = await generateAndSendQuittance(societyId, inv.id, settlementDate(inv.payments), context.userId);
      if (result.success) generated += 1;
      else failed += 1;
    }

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "Invoice",
      entityId: societyId,
      details: {
        event: "BULK_MISSING_QUITTANCE_GENERATION",
        ...checks, retryIds: retry.map(q => q.id),
        generated,
        failed,
        invoiceIds: batch.map((inv) => inv.id),
      },
    });

    revalidatePath("/facturation");
    revalidateSocietyAnalytics(societyId);
    return {
      success: true,
      data: { generated, failed, ...checks, remaining: missing.length - batch.length + repairs.length - retry.length },
    };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[generateMissingQuittances]", error);
    return { success: false, error: "Erreur lors du rattrapage des quittances" };
  }
}

/** Envoie la facture par email au locataire. */
export async function sendInvoiceToTenant(
  societyId: string,
  invoiceId: string
): Promise<ActionResult<{ sent: true }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "facturation", permission: "write" });

    const invoice = await prisma.invoice.findFirst({
      where: { id: invoiceId, societyId },
      include: {
        lease:{select:{updatedAt:true}},
        tenant: { select: { updatedAt:true, displayName: true, email: true, billingEmail: true, firstName: true, lastName: true, entityType: true, companyName: true } },
        society: { select: { name: true, signatoryName: true, legalMentions: true, vatRegime:true, siret:true } },
        lines: true,
      },
    });
    if (!invoice) return { success: false, error: "Facture introuvable" };

    if (invoice.status === "BROUILLON" || !invoice.invoiceNumber) return { success: false, error: "Validez la facture avant envoi." };
    if (unsafeInvoiceText(invoice)) return { success: false, error: BANK_TEXT_ERROR };
    if (invoice.invoiceType === "APPEL_LOYER") {
      const error = await invoiceRentRefusal(prisma, societyId, invoiceId);
      if (error) return { success: false, error };
    }
    const to = invoice.tenant.billingEmail || invoice.tenant.email;
    if (!to) return { success: false, error: "Le locataire n'a pas d'adresse email" };

    const tenantName =
      invoice.tenant.entityType === "PERSONNE_MORALE"
        ? (invoice.tenant.companyName ?? "—")
        : `${invoice.tenant.firstName ?? ""} ${invoice.tenant.lastName ?? ""}`.trim() || "—";

    const period = invoice.periodStart
      ? new Date(invoice.periodStart).toLocaleDateString("fr-FR", { month: "long", year: "numeric" })
      : new Date(invoice.issueDate).toLocaleDateString("fr-FR", { month: "long", year: "numeric" });

    const { getMandataireBccEmails: getMBcc } = await import("@/lib/tenant-email-routing");
    const mandataireBcc = await getMBcc(invoice.tenantId, "invoice", [to]);

    const clearance = await emissionClearance(societyId, invoiceId, undefined, invoice);
    if (!clearance) return { success:false, error:HOLD };
    const pending = await prisma.emailDeliveryProof.findFirst({
      where: pendingDocument(societyId, invoiceId),
      select: { id: true },
    });
    if (pending) return { success: false, error: "Un envoi reste à confirmer. Consultez la preuve de distribution avant de réessayer." };
    const emailQuotaError = await consumeEmailQuota(societyId);
    if (emailQuotaError) return { success: false, error: emailQuotaError };
    if (!await emissionClearance(societyId,invoiceId,clearance.version)) return { success:false, error:HOLD };
    const result = await sendInvoiceEmail({
      to,
      tenantName,
      invoiceRef: invoice.invoiceNumber ?? "",
      amount: invoice.totalTTC,
      dueDate: new Date(invoice.dueDate).toLocaleDateString("fr-FR"),
      period,
      societyName: invoice.society?.name ?? "",
      isAvoir: invoice.invoiceType === "AVOIR",
      items: invoice.lines.map((l) => ({ label: l.label, amount: l.totalTTC })),
      bcc: mandataireBcc.length > 0 ? mandataireBcc : undefined,
      proofContext: {
        societyId,
        entityType: "Invoice",
        entityId: invoice.id,
        tenantId: invoice.tenantId,
        leaseId: invoice.leaseId ?? undefined,
        invoiceId: invoice.id,
      },
    });

    if (!result.success) return { success: false, error: result.error ?? "Erreur d'envoi" };

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "SEND_EMAIL",
      entity: "Invoice",
      entityId: invoice.id,
      details: { to, invoiceNumber: invoice.invoiceNumber },
    });

    return { success: true, data: { sent: true } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    const msg = error instanceof Error ? error.message : String(error);
    console.error("[sendInvoiceToTenant] exception:", msg);
    return { success: false, error: msg };
  }
}

function originBeforeCredit(creditId: string) {
  // L’avoir courant vient d’être émis. Le compter une seconde fois fausserait le surplus.
  const credits = INVOICE_REMAINING_DUE_SELECT.creditNotes;
  return {
    id: true, status: true, ...INVOICE_REMAINING_DUE_SELECT,
    creditNotes: { ...credits, where: { ...credits.where, id: { not: creditId } } },
  } satisfies Prisma.InvoiceSelect;
}

async function lettrerAvoirSurOrigine(
  tx: Prisma.TransactionClient,
  societyId: string,
  avoir: { id: string; invoiceType: string; totalTTC: number; creditNoteForId: string | null },
): Promise<{ origineId: string; origineStatut: InvoiceStatus; avoirSolde: boolean } | null> {
  if (avoir.invoiceType !== "AVOIR" || !avoir.creditNoteForId) return null;
  const original = await tx.invoice.findFirst({
    where: { id: avoir.creditNoteForId, societyId },
    select: originBeforeCredit(avoir.id),
  });
  if (!original || ["ANNULEE", "PAYE", "BROUILLON"].includes(original.status)) return null;
  const remaining = invoiceOutstanding(original, { basis: "locataire" });
  if (remaining <= 0.01) return null;
  const credit = -avoir.totalTTC;
  if (credit <= 0.01) return null;
  const origineStatut: InvoiceStatus = remaining - credit <= 0.01 ? "PAYE" : "PARTIELLEMENT_PAYE";
  await tx.invoice.update({ where: { id: original.id }, data: { status: origineStatut } });
  const avoirSolde = credit <= remaining + 0.01;
  if (avoirSolde) await tx.invoice.update({ where: { id: avoir.id }, data: { status: "PAYE" } });
  return { origineId: original.id, origineStatut, avoirSolde };
}

/**
 * Contrôle d'un avoir avant validation (garde-fous du 15/12/2026, src/lib/credit-note-guards.ts) :
 * montant négatif obligatoire ; surplus par rapport au reste dû de la facture d'origine
 * calculé (null si pas d'origine ou pas de surplus).
 */
async function controlerAvoirAvantValidation(
  societyId: string,
  avoir: { id: string; invoiceType: string; totalTTC: number; creditNoteForId: string | null; lines?: {label:string}[]; note?:string|null },
): Promise<{ error: string } | { surplus: CreditNoteSurplus & { message: string } | null }> {
  if (avoir.invoiceType !== "AVOIR") return { surplus: null };
  const signError = creditNoteSignError(avoir.totalTTC);
  if (signError) return { error: signError };
  if (!avoir.creditNoteForId) {
    if ([avoir.note,...(avoir.lines??[]).map(l=>l.label)].some(text=>/indexation|révision (du |de )?loyer/i.test(text??"")))
      return {error:"Rattachez l’avoir d’indexation à la facture d’origine et vérifiez les crédits existants."};
    return { surplus: null };
  }
  const origin = await prisma.invoice.findFirst({
    where: { id: avoir.creditNoteForId, societyId },
    select: {
      invoiceNumber: true,
      status: true,
      totalTTC: true,
      payments: { select: { amount: true } },
      creditNotes: {
        where: { id: { not: avoir.id }, invoiceType: "AVOIR", status: { notIn: ["BROUILLON", "ANNULEE"] } },
        select: { totalTTC: true, status: true, invoiceType: true },
      },
    },
  });
  if (!origin) return { surplus: null };
  const surplus = computeCreditNoteSurplus(avoir.totalTTC, origin);
  if (!hasCreditNoteSurplus(surplus)) return { surplus: null };
  return { surplus: { ...surplus, message: creditNoteSurplusMessage(surplus, origin.invoiceNumber) } };
}

/**
 * Garde « un seul appel de loyer par bail et par période » à la validation
 * (src/lib/rent-call-guard.ts) : refus si un appel émis (ni brouillon ni annulé),
 * non neutralisé par un avoir total, existe pour le même bail et la même période.
 * Couvre les brouillons dupliqués ou saisis à la main. `dejaValides` : appels
 * validés plus tôt dans le même lot (clé bail + période).
 */
async function controlerDoublonAppelAvantValidation(
  societyId: string,
  draft: { id: string; invoiceType: string; leaseId?: string | null; periodStart?: Date | null; periodEnd?: Date | null },
  dejaValides?: Set<string>,
): Promise<string | null> {
  if (draft.invoiceType !== "APPEL_LOYER" || !draft.leaseId || !draft.periodStart || !draft.periodEnd) return null;
  const cle = `${draft.leaseId}|${new Date(draft.periodStart).getTime()}|${new Date(draft.periodEnd).getTime()}`;
  if (dejaValides?.has(cle)) {
    return "Un autre appel de loyer du même bail et de la même période est validé dans ce lot : celui-ci est écarté.";
  }
  const candidats = await prisma.invoice.findMany({
    where: rentCallGuardWhere(societyId, draft.leaseId, { from: draft.periodStart, to: draft.periodEnd }, { emittedOnly: true }),
    select: RENT_CALL_GUARD_SELECT,
  });
  const existant = findBlockingRentCall(
    candidats,
    { periodStart: draft.periodStart, periodEnd: draft.periodEnd, excludeId: draft.id },
    "exact",
  );
  if (existant) return rentCallDuplicateMessage(existant);
  dejaValides?.add(cle);
  return null;
}

export type AvoirSurplusWarning = CreditNoteSurplus & { message: string };

/** Brouillon validé entre-temps par une autre session : la transition est abandonnée. */
class DraftAlreadyValidatedError extends Error {
  constructor() {
    super("Facture introuvable ou déjà validée");
    this.name = "DraftAlreadyValidatedError";
  }
}

/**
 * Transition BROUILLON → VALIDEE d'un brouillon, dans la transaction et
 * conditionnée au statut (le perdant d'une validation simultanée n'écrit rien),
 * puis écriture de vente **obligatoire** (audit A274, 18/12/2026) : si elle ne
 * peut pas être constituée, `InvoiceJournalEntryError` annule la transaction —
 * la facture reste en brouillon, sans numéro consommé.
 */
async function transitionBrouillonVersValidee(
  tx: Prisma.TransactionClient,
  societyId: string,
  invoiceId: string,
  validatedAt: Date,
  draft: { invoiceType: string; updatedAt: Date; note: string | null; creditNoteForId: string | null; lines: { label: string }[] },
): Promise<string> {
  const { invoiceType } = draft;
  if (invoiceType === "REGULARISATION_CHARGES" || (invoiceType === "AVOIR" && !draft.creditNoteForId &&
      (draft.note?.startsWith("Régularisation des charges") || draft.lines?.some(l => l.label.startsWith("Régularisation de charges"))))) {
    await checkChargeDraft(tx, societyId, invoiceId);
  }
  if (invoiceType === "APPEL_LOYER") {
    const error = await invoiceRentRefusal(tx, societyId, invoiceId, true);
    if (error) throw new RentIssueError(error);
  }
  const number = invoiceType === "AVOIR" ? await getNextCreditNoteNumber(societyId, tx) : await getNextInvoiceNumber(societyId, tx);
  const { count } = await tx.invoice.updateMany({
    where: { id: invoiceId, societyId, status: "BROUILLON", updatedAt: draft.updatedAt },
    data: { status: "VALIDEE", validatedAt, invoiceNumber: number },
  });
  if (count !== 1) throw new DraftAlreadyValidatedError();
  await tx.depositReservation.create({ data: { societyId, invoiceId, invoiceNumber: number, state: "READY" } });
  await createCustomerInvoiceJournalEntry(tx, societyId, invoiceId);
  return number;
}

/** Message d'une validation refusée pour une raison comptable, sinon null. */
function motifRefusComptable(error: unknown): string | null {
  if (error instanceof ChargeIssueError || error instanceof InvoiceJournalEntryError) return error.message;
  if (error instanceof JournalBalanceError) {
    return `Validation annulée : l'écriture de vente n'a pas pu être créée (${error.message})`;
  }
  if (error instanceof RentIssueError) return error.message;
  if (error instanceof DraftAlreadyValidatedError) return error.message;
  return null;
}

export async function validateInvoice(
  societyId: string,
  invoiceId: string,
  options: { confirmerSurplusAvoir?: boolean } = {}
): Promise<ActionResult<{ id: string; invoiceNumber: string }> & { surplusAvoir?: AvoirSurplusWarning }> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "facturation", permission: "write" });

    const invoice = await prisma.invoice.findFirst({
      where: { id: invoiceId, societyId, status: "BROUILLON" },
      select: { society: { select: { name: true, signatoryName: true, legalMentions: true } }, tenant: { select: { displayName: true, companyName: true, firstName: true, lastName: true } }, note: true, lines: { select: { label: true } }, id: true, updatedAt: true, invoiceNumber: true, invoiceType: true, totalTTC: true, creditNoteForId: true, leaseId: true, periodStart: true, periodEnd: true },
    });
    if (!invoice) return { success: false, error: "Facture introuvable ou déjà validée" };

    if (unsafeInvoiceText(invoice)) return { success: false, error: BANK_TEXT_ERROR };
    // Garde-fous des avoirs : montant négatif ; surplus sur la facture d'origine confirmé explicitement.
    const controle = await controlerAvoirAvantValidation(societyId, invoice);
    if ("error" in controle) return { success: false, error: controle.error };
    const doublon = await controlerDoublonAppelAvantValidation(societyId, invoice);
    if (doublon) return { success: false, error: doublon };
    if (controle.surplus && !options.confirmerSurplusAvoir) {
      return {
        success: false,
        error: `${controle.surplus.message} Confirmez la validation depuis la fiche de l'avoir.`,
        surplusAvoir: controle.surplus,
      };
    }

    const { invoiceNumber, lettrage } = await prisma.$transaction(async (tx) => {
      const number = await transitionBrouillonVersValidee(tx, societyId, invoiceId, new Date(), invoice);
      const lettrage = await lettrerAvoirSurOrigine(tx, societyId, invoice);
      return { invoiceNumber: number, lettrage };
    });
    if (lettrage) revalidatePath(`/facturation/${lettrage.origineId}`);

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Invoice",
      entityId: invoiceId,
      details: { transition: "BROUILLON → VALIDEE", invoiceNumber, ...(lettrage ? { lettrage } : {}) },
    });

    // Webhooks (API publique) : facture émise ; facture d'origine soldée par l'avoir.
    await emitInvoiceEvents(societyId, "invoice.created", [invoiceId]);
    if (lettrage?.origineStatut === "PAYE") await emitInvoiceEvents(societyId, "invoice.paid", [lettrage.origineId]);

    revalidatePath("/facturation");
    revalidatePath(`/facturation/${invoiceId}`);
    revalidateSocietyAnalytics(societyId);
    return { success: true, data: { id: invoiceId, invoiceNumber: invoiceNumber! } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    if (error instanceof NoOpenFiscalYearError) return { success: false, error: error.message };
    if (error instanceof ClosedFiscalYearError) return { success: false, error: error.message };
    const motif = motifRefusComptable(error);
    if (motif) return { success: false, error: motif };
    console.error("[validateInvoice]", error);
    return { success: false, error: "Erreur lors de la validation" };
  }
}

/**
 * Duplique une facture en nouveau brouillon, sans reprendre les paiements ni les numéros.
 */
export async function duplicateInvoiceAsDraft(
  societyId: string,
  invoiceId: string
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "facturation", permission: "write" });

    const invoice = await prisma.invoice.findFirst({
      where: { id: invoiceId, societyId },
      include: { lines: true },
    });
    if (!invoice) return { success: false, error: "Facture introuvable" };

    const draft = await prisma.invoice.create({
      data: {
        societyId,
        tenantId: invoice.tenantId,
        leaseId: invoice.leaseId,
        buildingId: invoice.buildingId,
        invoiceType: invoice.invoiceType,
        status: "BROUILLON",
        issueDate: new Date(),
        dueDate: invoice.dueDate,
        periodStart: invoice.periodStart,
        periodEnd: invoice.periodEnd,
        totalHT: invoice.totalHT,
        totalVAT: invoice.totalVAT,
        totalTTC: invoice.totalTTC,
        note: invoice.note,
        creditNoteForId: invoice.invoiceType === "AVOIR" ? invoice.creditNoteForId : null,
        isThirdPartyManaged: invoice.isThirdPartyManaged,
        managementFeeHT: invoice.managementFeeHT,
        managementFeeVAT: invoice.managementFeeVAT,
        managementFeeTTC: invoice.managementFeeTTC,
        expectedNetAmount: invoice.expectedNetAmount,
        lines: {
          create: invoice.lines.map((line) => ({
            label: line.label,
            quantity: line.quantity,
            unitPrice: line.unitPrice,
            vatRate: line.vatRate,
            totalHT: line.totalHT,
            totalVAT: line.totalVAT,
            totalTTC: line.totalTTC,
            accountingAccountCode: line.accountingAccountCode,
          })),
        },
      },
      select: { id: true, tenantId: true },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "Invoice",
      entityId: draft.id,
      details: { action: "duplicate_as_draft", sourceInvoiceId: invoiceId },
    });

    revalidatePath("/facturation");
    revalidatePath(`/facturation/${draft.id}`);
    revalidatePath(`/locataires/${draft.tenantId}`);
    revalidateSocietyAnalytics(societyId);
    return { success: true, data: { id: draft.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[duplicateInvoiceAsDraft]", error);
    return { success: false, error: "Erreur lors de la duplication" };
  }
}

/**
 * Valide en masse un lot de factures brouillon.
 */
export async function validateBatchInvoices(
  societyId: string,
  invoiceIds: string[]
): Promise<ActionResult<{ validated: number; ecartes: { id: string; motif: string }[] }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "facturation", permission: "write" });

    const drafts = await prisma.invoice.findMany({
      where: { id: { in: invoiceIds }, societyId, status: "BROUILLON" },
      select: { society: { select: { name: true, signatoryName: true, legalMentions: true } }, tenant: { select: { displayName: true, companyName: true, firstName: true, lastName: true } }, note: true, lines: { select: { label: true } }, id: true, updatedAt: true, invoiceNumber: true, invoiceType: true, totalTTC: true, creditNoteForId: true, leaseId: true, periodStart: true, periodEnd: true },
      // Numéros attribués dans l'ordre de création des brouillons (ordre stable et lisible).
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });

    // Garde-fous des avoirs : un avoir positif ou dépassant le reste dû de sa facture d'origine
    // est écarté du lot (motif rendu) ; il se valide depuis sa fiche, après confirmation.
    const ecartes: { id: string; motif: string }[] = [];
    const aValider: typeof drafts = [];
    const appelsValides = new Set<string>();
    for (const draft of drafts) {
      if (unsafeInvoiceText(draft)) { ecartes.push({ id: draft.id, motif: BANK_TEXT_ERROR }); continue; }
      const controle = await controlerAvoirAvantValidation(societyId, draft);
      const doublon = "error" in controle || controle.surplus ? null : await controlerDoublonAppelAvantValidation(societyId, draft, appelsValides);
      if ("error" in controle) ecartes.push({ id: draft.id, motif: controle.error });
      else if (doublon) ecartes.push({ id: draft.id, motif: doublon });
      else if (controle.surplus) ecartes.push({ id: draft.id, motif: `${controle.surplus.message} À valider depuis la fiche de l'avoir, après confirmation.` });
      else aValider.push(draft);
    }

    // Validation séquentielle — chaque facture reçoit un numéro unique dans l'ordre
    const validatedAt = new Date();
    let lettres = 0;
    let validated = 0;
    // Webhooks (API publique) : seulement les validations dont la transaction a abouti,
    // annoncées même si une validation suivante échoue.
    const validatedIds: string[] = [];
    const originesSoldees: string[] = [];
    try {
      for (const draft of aValider) {
        try {
          const lettrage = await prisma.$transaction(async (tx) => {
            await transitionBrouillonVersValidee(tx, societyId, draft.id, validatedAt, draft);
            return lettrerAvoirSurOrigine(tx, societyId, draft);
          });
          validated++;
          validatedIds.push(draft.id);
          if (lettrage) {
            lettres++;
            if (lettrage.origineStatut === "PAYE") originesSoldees.push(lettrage.origineId);
          }
        } catch (error) {
          // Écriture de vente impossible ou brouillon validé entre-temps : ce
          // brouillon est écarté avec son motif (transaction annulée, il reste
          // en brouillon), le reste du lot continue (audit A274).
          const motif = motifRefusComptable(error);
          if (!motif) throw error;
          ecartes.push({ id: draft.id, motif });
        }
      }
    } finally {
      await emitInvoiceEvents(societyId, "invoice.created", validatedIds);
      await emitInvoiceEvents(societyId, "invoice.paid", originesSoldees);
    }

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Invoice",
      entityId: invoiceIds.join(","),
      details: { transition: "BROUILLON → VALIDEE", count: validated, avoirsLettres: lettres, avoirsEcartes: ecartes.length },
    });

    revalidatePath("/facturation");
    revalidateSocietyAnalytics(societyId);
    return { success: true, data: { validated, ecartes } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    if (error instanceof NoOpenFiscalYearError) return { success: false, error: error.message };
    if (error instanceof ClosedFiscalYearError) return { success: false, error: error.message };
    console.error("[validateBatchInvoices]", error);
    return { success: false, error: "Erreur lors de la validation en masse" };
  }
}

/**
 * Annule un BROUILLON (jamais numéroté, sans écriture comptable).
 *
 * Une facture validée ne s'annule pas : elle est numérotée et comptabilisée,
 * seul un avoir (createCreditNote) la neutralise (anomalie B16, audit du
 * 14/12/2026). L'ancienne branche « annulation + avoir automatique » passait
 * la facture en ANNULEE — exclue des soldes — alors que son avoir restait
 * compté : crédit fantôme au compte du locataire.
 */
export async function cancelInvoice(
  societyId: string,
  invoiceId: string,
  reason?: string
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "facturation", permission: "write" });

    const invoice = await prisma.invoice.findFirst({
      where: { id: invoiceId, societyId },
      select: { id: true, status: true, stripeCheckoutSessionId: true, society: { select: { stripeConnectId: true } } },
    });
    if (!invoice) return { success: false, error: "Facture introuvable" };
    if (invoice.status === "ANNULEE") return { success: false, error: "Facture déjà annulée" };
    if (invoice.status !== "BROUILLON") {
      return {
        success: false,
        error: "Une facture validée ne peut pas être annulée : émettez un avoir",
      };
    }

    await prisma.invoice.update({
      where: { id: invoiceId },
      data: { status: "ANNULEE", cancelledAt: new Date(), cancelReason: reason ?? null },
    });

    // Lien de paiement encore ouvert : expiré chez Stripe (revue A299). Un échec est
    // journalisé sans bloquer l'annulation ; un paiement tardif irait au crédit.
    const accountId = invoice.society?.stripeConnectId;
    if (invoice.stripeCheckoutSessionId && accountId) {
      try {
        const { expireInvoiceCheckout } = await import("@/lib/stripe-connect");
        await expireInvoiceCheckout(accountId, invoice.stripeCheckoutSessionId);
      } catch (error) {
        reportError("cancelInvoice.expire-stripe-session", error, { invoiceId });
      }
    }

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Invoice",
      entityId: invoiceId,
      details: { transition: "BROUILLON → ANNULEE", reason },
    });

    revalidatePath("/facturation");
    revalidatePath(`/facturation/${invoiceId}`);
    revalidateSocietyAnalytics(societyId);
    return { success: true, data: { id: invoiceId } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[cancelInvoice]", error);
    return { success: false, error: "Erreur lors de l'annulation" };
  }
}


/**
 * Solde un avoir (AVOIR) en statut VALIDEE ou EN_ATTENTE → PAYE.
 * Utilisé pour confirmer qu'un avoir a été remboursé ou imputé.
 */
export async function settleAvoir(
  societyId: string,
  invoiceId: string
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "facturation", permission: "write" });

    const invoice = await prisma.invoice.findFirst({
      where: { id: invoiceId, societyId, invoiceType: "AVOIR" },
      select: { id: true, updatedAt: true, status: true, totalTTC: true, creditNoteForId: true },
    });
    if (!invoice) return { success: false, error: "Avoir introuvable" };
    if (!["VALIDEE", "EN_ATTENTE", "ENVOYEE"].includes(invoice.status)) {
      return { success: false, error: "Cet avoir ne peut pas être soldé dans son état actuel" };
    }

    const change = await prisma.$transaction(async tx => {
      if (invoice.creditNoteForId && !await tx.invoice.findFirst({
        where: { societyId, id: invoice.creditNoteForId }, select: { id: true },
      })) throw new PaymentConflictError("Facture d’origine introuvable dans cette société.");
      const ids = invoice.creditNoteForId ? [invoice.id, invoice.creditNoteForId] : [invoice.id];
      await lockInvoices(tx, ids);
      const reserved = await tx.invoice.updateMany({
        where: { id: invoiceId, societyId, invoiceType: "AVOIR", status: invoice.status,
          updatedAt: invoice.updatedAt, creditNoteForId: invoice.creditNoteForId, totalTTC: invoice.totalTTC },
        data: { status: "PAYE" },
      });
      if (reserved.count !== 1) throw new PaymentConflictError("Cet avoir a changé ou a déjà été soldé. Actualisez sa fiche.");
      if (!invoice.creditNoteForId) return null;
      const original = await tx.invoice.findFirst({
        where: { id: invoice.creditNoteForId, societyId },
        select: originBeforeCredit(invoice.id),
      });
      if (!original) throw new PaymentConflictError("Facture d’origine introuvable dans cette société.");
      if (["ANNULEE", "PAYE", "BROUILLON"].includes(original.status)) return null;
      const remaining = invoiceOutstanding(original, { basis: "locataire" });
      const after = remaining + invoice.totalTTC;
      const status = after <= 0.01 ? "PAYE" : after < remaining ? "PARTIELLEMENT_PAYE" : null;
      if (!status) return null;
      await tx.invoice.update({ where: { id: original.id, societyId }, data: { status } });
      return { id: original.id, status };
    });
    if (change) {
      revalidatePath(`/facturation/${change.id}`);
      if (change.status === "PAYE") await emitInvoiceEvents(societyId, "invoice.paid", [change.id]);
    }

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Invoice",
      entityId: invoiceId,
      details: { transition: `${invoice.status} → PAYE`, settled: true },
    });

    revalidatePath("/facturation");
    revalidatePath(`/facturation/${invoiceId}`);
    revalidateSocietyAnalytics(societyId);
    return { success: true, data: { id: invoiceId } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    if (error instanceof PaymentConflictError) return { success: false, error: error.message };
    console.error("[settleAvoir]", error);
    return { success: false, error: "Erreur lors du solde de l'avoir" };
  }
}
/**
 * Marque une facture comme litigieuse.
 */
export async function markAsLitigious(
  societyId: string,
  invoiceId: string
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "facturation", permission: "write" });

    const invoice = await prisma.invoice.findFirst({
      where: {
        id: invoiceId,
        societyId,
        status: { in: ["EN_RETARD", "RELANCEE"] },
      },
    });
    if (!invoice) return { success: false, error: "Facture introuvable ou statut incompatible" };

    await prisma.invoice.update({
      where: { id: invoiceId },
      data: { status: "LITIGIEUX" },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Invoice",
      entityId: invoiceId,
      details: { transition: `${invoice.status} → LITIGIEUX` },
    });

    revalidatePath("/facturation");
    revalidatePath(`/facturation/${invoiceId}`);
    revalidateSocietyAnalytics(societyId);
    return { success: true, data: { id: invoiceId } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[markAsLitigious]", error);
    return { success: false, error: "Erreur lors du passage en litigieux" };
  }
}

/**
 * Marque une facture comme irrécouvrable (perte).
 */
export async function markAsIrrecoverable(
  societyId: string,
  invoiceId: string
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "facturation", permission: "write" });

    const invoice = await prisma.invoice.findFirst({
      where: {
        id: invoiceId,
        societyId,
        status: { in: ["EN_RETARD", "RELANCEE", "LITIGIEUX"] },
      },
    });
    if (!invoice) return { success: false, error: "Facture introuvable ou statut incompatible" };

    await prisma.invoice.update({
      where: { id: invoiceId },
      data: { status: "IRRECOUVRABLE" },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Invoice",
      entityId: invoiceId,
      details: { transition: `${invoice.status} → IRRECOUVRABLE` },
    });

    revalidatePath("/facturation");
    revalidatePath(`/facturation/${invoiceId}`);
    revalidateSocietyAnalytics(societyId);
    return { success: true, data: { id: invoiceId } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[markAsIrrecoverable]", error);
    return { success: false, error: "Erreur lors du passage en irrécouvrable" };
  }
}

/**
 * Rattache une facture à un immeuble (pour les factures sans bail).
 * Passe null pour supprimer le rattachement.
 */
export async function linkInvoiceToBuilding(
  societyId: string,
  invoiceId: string,
  buildingId: string | null,
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "facturation", permission: "write" });

    const invoice = await prisma.invoice.findFirst({
      where: { id: invoiceId, societyId },
      select: { id: true, buildingId: true },
    });
    if (!invoice) return { success: false, error: "Facture introuvable" };

    if (buildingId) {
      const building = await prisma.building.findFirst({
        where: { id: buildingId, societyId },
        select: { id: true },
      });
      if (!building) return { success: false, error: "Immeuble introuvable" };
    }

    await prisma.invoice.update({
      where: { id: invoiceId },
      data: { buildingId },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Invoice",
      entityId: invoiceId,
      details: { buildingId, previousBuildingId: invoice.buildingId },
    });

    revalidatePath("/facturation");
    revalidatePath(`/facturation/${invoiceId}`);
    revalidateSocietyAnalytics(societyId);
    return { success: true, data: { id: invoiceId } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[linkInvoiceToBuilding]", error);
    return { success: false, error: "Erreur lors du rattachement à l'immeuble" };
  }
}
export async function updateInvoiceNote(
  societyId: string,
  invoiceId: string,
  note: string | null
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "facturation", permission: "write" });

    const parsed = updateInvoiceNoteSchema.safeParse({ invoiceId, note });
    if (!parsed.success) {
      return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };
    }

    const updated = await prisma.invoice.updateMany({
      where: { id: invoiceId, societyId, status: "BROUILLON" },
      data: { note: parsed.data.note ?? null },
    });
    if (updated.count !== 1) return { success: false, error: "Seule la note d’un brouillon peut être modifiée." };

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Invoice",
      entityId: invoiceId,
      details: { field: "note" },
    });

    revalidatePath(`/facturation/${invoiceId}`);
    return { success: true, data: { id: invoiceId } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[updateInvoiceNote]", error);
    return { success: false, error: "Erreur lors de la mise à jour de la note" };
  }
}


/** Suppression d'un brouillon automatique : attente du verrou du bail bornée (R14, M-3). */
const DRAFT_DELETION_TRANSACTION_OPTIONS = { timeout: 15_000, maxWait: 5_000 };
const DRAFT_DELETION_BUSY_MESSAGE =
  "La génération automatique des appels de loyer est en cours pour ce bail, réessayez dans un instant.";

/** Délai d'une transaction interactive dépassé (attente du verrou ou de la connexion) : code Prisma P2028. */
function isTransactionTimeout(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "P2028";
}

/**
 * Supprime définitivement un brouillon de facture (hard delete).
 * Seul le statut BROUILLON est autorisé — une facture validée ne peut pas être supprimée.
 * Brouillon d'appel de loyer créé par la tâche generate-drafts (`autoGeneratedAt`) :
 * la suppression est tracée (bail + période, `RentCallDraftDeletion`) dans la même
 * transaction, sous le verrou du bail — la tâche ne recrée plus la période et la
 * signale une fois (décision du 16/12/2026, « Trace + avertissement »).
 */
export async function deleteDraftInvoice(
  societyId: string,
  invoiceId: string
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "facturation", permission: "delete" });

    const invoice = await prisma.invoice.findFirst({
      where: { id: invoiceId, societyId },
      select: {
        id: true,
        status: true,
        invoiceType: true,
        leaseId: true,
        tenantId: true,
        periodStart: true,
        periodEnd: true,
        autoGeneratedAt: true,
      },
    });
    if (!invoice) return { success: false, error: "Facture introuvable" };
    if (invoice.status !== "BROUILLON") {
      return { success: false, error: "Seuls les brouillons peuvent être supprimés" };
    }

    const traced =
      invoice.autoGeneratedAt != null &&
      invoice.invoiceType === "APPEL_LOYER" &&
      invoice.leaseId != null &&
      invoice.periodStart != null &&
      invoice.periodEnd != null;
    if (traced) {
      const leaseId = invoice.leaseId!;
      const deleted = await prisma.$transaction(async (tx) => {
        await lockLeaseRentCalls(tx, leaseId);
        const { count } = await tx.invoice.deleteMany({ where: { id: invoiceId, societyId, status: "BROUILLON" } });
        if (count !== 1) return false;
        await tx.rentCallDraftDeletion.create({
          data: {
            societyId,
            leaseId,
            tenantId: invoice.tenantId,
            invoiceId,
            periodStart: invoice.periodStart!,
            periodEnd: invoice.periodEnd!,
            deletedBy: context.userId,
          },
        });
        return true;
        // Relecture R14 (M-3) : attente bornée du verrou du bail (la tâche quotidienne
        // peut le tenir jusqu'à 60 s) ; au-delà, message clair ci-dessous.
      }, DRAFT_DELETION_TRANSACTION_OPTIONS);
      if (!deleted) return { success: false, error: "Seuls les brouillons peuvent être supprimés" };
    } else {
      await prisma.invoice.delete({ where: { id: invoiceId } });
    }

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "DELETE",
      entity: "Invoice",
      entityId: invoiceId,
      details: traced
        ? { reason: "Suppression brouillon", brouillonAutomatique: true, periode: { debut: invoice.periodStart, fin: invoice.periodEnd } }
        : { reason: "Suppression brouillon" },
    });

    revalidatePath("/facturation");
    revalidateSocietyAnalytics(societyId);
    return { success: true, data: { id: invoiceId } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    if (isTransactionTimeout(error)) return { success: false, error: DRAFT_DELETION_BUSY_MESSAGE };
    console.error("[deleteDraftInvoice]", error);
    return { success: false, error: "Erreur lors de la suppression" };
  }
}

/**
 * Met à jour les dates et les lignes d'un brouillon de facture.
 * Seul le statut BROUILLON est autorisé.
 */
/** Le brouillon a changé de statut entre la lecture et l'écriture (validation concurrente). */
class DraftNoLongerEditableError extends Error {
  constructor() {
    super("Ce brouillon vient d'être validé ou modifié par ailleurs : vos modifications n'ont pas été enregistrées. Rechargez la page.");
  }
}

/**
 * Réserve le brouillon dans la transaction : la mise à jour conditionnée au statut
 * pose le verrou de ligne et échoue si la facture a été validée entre-temps
 * (même faille que A276, ici pour la modification d'un brouillon).
 */
async function reserveDraftForUpdate(tx: Prisma.TransactionClient, societyId: string, invoiceId: string) {
  const reserved = await tx.invoice.updateMany({
    where: { id: invoiceId, societyId, status: "BROUILLON" },
    data: { updatedAt: new Date() },
  });
  if (reserved.count !== 1) throw new DraftNoLongerEditableError();
}

export async function updateDraftInvoice(
  societyId: string,
  invoiceId: string,
  input: UpdateDraftInvoiceInput
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "facturation", permission: "write" });

    const invoice = await prisma.invoice.findFirst({
      where: { id: invoiceId, societyId },
      select: { id: true, status: true, invoiceType: true },
    });
    if (!invoice) return { success: false, error: "Facture introuvable" };
    if (invoice.status !== "BROUILLON") {
      return { success: false, error: "Seuls les brouillons peuvent être modifiés" };
    }

    const parsed = updateDraftInvoiceSchema.safeParse(input);
    if (!parsed.success) {
      return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };
    }

    // Arrondi au centime par ligne, totaux = somme des lignes (règle unique A287).
    const lines = computeLines(parsed.data.lines);
    const totals = invoiceTotalsFromLines(lines);
    if (invoice.invoiceType === "AVOIR") {
      const signError = creditNoteSignError(totals.totalTTC);
      if (signError) return { success: false, error: signError };
    }

    await prisma.$transaction(async (tx) => {
      await reserveDraftForUpdate(tx, societyId, invoiceId);
      await tx.invoiceLine.deleteMany({ where: { invoiceId } });
      await tx.invoice.update({
        where: { id: invoiceId },
        data: {
          issueDate: new Date(parsed.data.issueDate),
          dueDate: new Date(parsed.data.dueDate),
          periodStart: parsed.data.periodStart ? new Date(parsed.data.periodStart) : null,
          periodEnd: parsed.data.periodEnd ? new Date(parsed.data.periodEnd) : null,
          ...totals,
          lines: { create: lines },
        },
      });
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Invoice",
      entityId: invoiceId,
      details: { reason: "Modification brouillon" },
    });

    revalidatePath("/facturation");
    revalidatePath(`/facturation/${invoiceId}`);
    revalidateSocietyAnalytics(societyId);
    return { success: true, data: { id: invoiceId } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    if (error instanceof DraftNoLongerEditableError) return { success: false, error: error.message };
    console.error("[updateDraftInvoice]", error);
    return { success: false, error: "Erreur lors de la modification" };
  }
}

/**
 * Met à jour uniquement les dates d'un brouillon.
 */
export async function updateDraftDates(
  societyId: string,
  invoiceId: string,
  input: { issueDate: string; dueDate: string; periodStart?: string | null; periodEnd?: string | null }
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "facturation", permission: "write" });

    const invoice = await prisma.invoice.findFirst({
      where: { id: invoiceId, societyId },
      select: { id: true, status: true },
    });
    if (!invoice) return { success: false, error: "Facture introuvable" };
    if (invoice.status !== "BROUILLON") return { success: false, error: "Seuls les brouillons peuvent être modifiés" };
    if (!input.issueDate || !input.dueDate) return { success: false, error: "Les dates d'émission et d'échéance sont requises" };

    const updated = await prisma.invoice.updateMany({
      where: { id: invoiceId, societyId, status: "BROUILLON" },
      data: {
        issueDate: new Date(input.issueDate),
        dueDate: new Date(input.dueDate),
        periodStart: input.periodStart ? new Date(input.periodStart) : null,
        periodEnd: input.periodEnd ? new Date(input.periodEnd) : null,
      },
    });
    if (updated.count !== 1) throw new DraftNoLongerEditableError();

    await createAuditLog({ societyId, userId: context.userId, action: "UPDATE", entity: "Invoice", entityId: invoiceId, details: { reason: "Modification dates brouillon" } });

    revalidatePath("/facturation");
    revalidatePath(`/facturation/${invoiceId}`);
    revalidateSocietyAnalytics(societyId);
    return { success: true, data: { id: invoiceId } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    if (error instanceof DraftNoLongerEditableError) return { success: false, error: error.message };
    console.error("[updateDraftDates]", error);
    return { success: false, error: "Erreur lors de la modification des dates" };
  }
}

/**
 * Met à jour uniquement les lignes d'un brouillon (recalcule les totaux).
 */
export async function updateDraftLines(
  societyId: string,
  invoiceId: string,
  lines: Array<{ label: string; quantity: number; unitPrice: number; vatRate: number }>
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "facturation", permission: "write" });

    const invoice = await prisma.invoice.findFirst({
      where: { id: invoiceId, societyId },
      select: { id: true, status: true, invoiceType: true },
    });
    if (!invoice) return { success: false, error: "Facture introuvable" };
    if (invoice.status !== "BROUILLON") return { success: false, error: "Seuls les brouillons peuvent être modifiés" };
    if (!lines.length) return { success: false, error: "Au moins une ligne est requise" };

    // Arrondi au centime par ligne, totaux = somme des lignes (règle unique A287).
    const computed = computeLines(lines);
    const totals = invoiceTotalsFromLines(computed);
    if (invoice.invoiceType === "AVOIR") {
      const signError = creditNoteSignError(totals.totalTTC);
      if (signError) return { success: false, error: signError };
    }

    await prisma.$transaction(async (tx) => {
      await reserveDraftForUpdate(tx, societyId, invoiceId);
      await tx.invoiceLine.deleteMany({ where: { invoiceId } });
      await tx.invoice.update({
        where: { id: invoiceId },
        data: { ...totals, lines: { create: computed } },
      });
    });

    await createAuditLog({ societyId, userId: context.userId, action: "UPDATE", entity: "Invoice", entityId: invoiceId, details: { reason: "Modification lignes brouillon" } });

    revalidatePath("/facturation");
    revalidatePath(`/facturation/${invoiceId}`);
    revalidateSocietyAnalytics(societyId);
    return { success: true, data: { id: invoiceId } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    if (error instanceof DraftNoLongerEditableError) return { success: false, error: error.message };
    console.error("[updateDraftLines]", error);
    return { success: false, error: "Erreur lors de la modification des lignes" };
  }
}
