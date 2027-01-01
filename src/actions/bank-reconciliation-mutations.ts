"use server";
import { loadBankTransactionShares } from "@/lib/tenant-bank-share";
import { toCents as moneyCents } from "@/lib/money-cents";
import { tenantResidual } from "@/lib/tenant-residual";


import { assertEntriesNotLettered, LetteredLineError, lockEntryLines } from "@/lib/lettering-guards";
import { prisma } from "@/lib/prisma";
import { balancedLines, JournalBalanceError } from "@/lib/journal-balance";
import { ForbiddenError } from "@/lib/permissions";
import { createAuditLog } from "@/lib/audit";
import { bankReconciliationSchema, type BankReconciliationInput } from "@/validations/bank";
import {
  ClosedFiscalYearError,
  JournalEntryNotEditableError,
  lockDraftJournalEntries,
  NoOpenFiscalYearError,
  requireOpenFiscalYearIdForDate,
} from "@/lib/accounting-period";
import { revalidatePath } from "next/cache";
import { releaseDepreciationLinesForEntries } from "@/lib/fixed-asset-depreciation";
import type { ActionResult } from "@/actions/society";
import { type InvoiceStatus, Prisma } from "@/generated/prisma/client";
import { generateAndSendQuittance } from "@/lib/quittance";
import { runAfterResponse } from "@/lib/after-response";
import { INVOICE_REMAINING_DUE_SELECT, invoiceRemainingDue } from "@/lib/invoice-unpaid";
import { invoiceCreditedAmount } from "@/lib/invoice-outstanding";
import {
  agencyCollectedInvoiceIds,
  BankEntryConflictError,
  buildBankAccountFallback,
  buildSupplierAccountFallback,
  createBankJournalEntryForTransaction,
  createGroupedReconciliation,
  GROUPED_RECONCILIATION_NOTE,
  createReconciliationRecord,
  resolveLoanComponentMatch, LOAN_FEE_PROMPT, type LoanFee, type LoanComponentMatch,
  AMBIGUOUS_LOAN_MESSAGE,
  findOwnPaymentJournalEntry,
  resolvePaymentReconciliationJournalEntry,
  reserveSinglePayment,
  isLoanLineFullyPaidAfterMatch,
  RECONCILIATION_PAYMENT_NOTE,
  roundCents,
  tenantDisplayName,
  upsertAccountingAccount,
} from "@/actions/bank-reconciliation-shared";
import {
  bankTransactionConsumed,
  lockBankTransaction,
  lockInvoices,
  PaymentConflictError,
} from "@/lib/payment-locks";
import {
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import { revalidateSocietyAnalytics } from "@/lib/revalidate-analytics";
import { becamePaid, emitPaymentOutcome } from "@/lib/webhooks/business-events";
import { BANK_PAYMENT_WHERE, reportPaymentGroupsMatching, sumMatchesAmount, toCents, withinOneCent } from "@/lib/agency-payment";
import { settleAgencyShare } from "@/lib/agency-settlement";
import { ensureTenantAccount, legacyBankEntryWithFees } from "@/lib/accounting-automation";

// Mêmes règles que recordPayment (invoice-lifecycle) : aucun encaissement sur
// une facture en brouillon ou annulée, ni sur un avoir ou une quittance (ce ne
// sont pas des créances à encaisser).
function nonReconcilableInvoiceError(invoice: {
  status: InvoiceStatus;
  invoiceType: string;
}): string | null {
  if (invoice.status === "BROUILLON" || invoice.status === "ANNULEE") {
    return "Impossible d'enregistrer un paiement sur une facture en brouillon ou annulée";
  }
  if (invoice.invoiceType === "AVOIR" || invoice.invoiceType === "QUITTANCE") {
    return "Un avoir ou une quittance ne peut pas être rapproché d'un encaissement";
  }
  return null;
}

// Rapprochement automatique : un conflit d'écriture de banque (écriture de
// transaction validée + écriture propre du paiement) écarte la paire sans
// arrêter le lot ; elle reste à traiter à la main.
async function reconcileOrSkipConflict(
  run: () => Promise<void>,
): Promise<boolean> {
  try {
    await run();
    return true;
  } catch (error) {
    if (error instanceof BankEntryConflictError) return false;
    // Une ligne modifiée entre-temps ne bloque pas le reste du lot.
    if (error instanceof PaymentConflictError) return false;
    throw error;
  }
}

// ─── Rapprochement automatique ────────────────────────────────────────────────

export async function autoReconcile(
  societyId: string,
  bankAccountId: string
): Promise<ActionResult<{ matched: number }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "banque", permission: "write" });

    const account = await prisma.bankAccount.findFirst({
      where: { id: bankAccountId, societyId },
    });
    if (!account) return { success: false, error: "Compte introuvable" };

    const [transactions, payments] = await Promise.all([
      prisma.bankTransaction.findMany({
        where: { bankAccountId, isReconciled: false },
        include: {
          bankAccount: {
            select: { id: true, bankName: true, accountName: true },
          },
        },
        orderBy: { transactionDate: "asc" },
      }),
      prisma.payment.findMany({
        // Jamais la part retenue par une agence : aucune somme reçue en banque.
        where: { isReconciled: false, ...BANK_PAYMENT_WHERE, invoice: { societyId } },
        include: {
          invoice: {
            select: { id: true, leaseId: true, isThirdPartyManaged: true, expectedNetAmount: true, managementFeeTTC: true },
          },
        },
        orderBy: { paidAt: "asc" },
      }),
    ]);

    let matched = 0;
    const usedPaymentIds = new Set<string>();
    const usedTransactionIds = new Set<string>();
    // Factures de compte rendu encaissées par l'agence (écriture
    // `invoice:<id>:agence`) : seules à bénéficier de la tolérance d'un
    // centime (net ajusté par l'arrondi, « Sur le net »), et seulement à défaut
    // de montant exact et avec un seul candidat.
    const reportInvoiceIds = await agencyCollectedInvoiceIds(
      prisma,
      societyId,
      payments.map((p) => ({ payment: { invoice: p.invoice } })),
    );
    const isReportPayment = (p: (typeof payments)[number]) => Boolean(p.invoice?.id && reportInvoiceIds.has(p.invoice.id));
    const sameCents = (a: number, b: number) => toCents(a) === toCents(b);

    for (const tx of transactions) {
      if (usedTransactionIds.has(tx.id)) continue;
      if (tx.amount <= 0) continue;

      // Passe 1 : match exact référence + montant
      const exactMatch = payments.find(
        (p) =>
          !usedPaymentIds.has(p.id) &&
          p.reference &&
          tx.reference &&
          p.reference === tx.reference &&
          sameCents(p.amount, tx.amount)
      );

      if (exactMatch) {
        if (!(await reconcileOrSkipConflict(() => createReconciliationRecord(tx.id, exactMatch.id, exactMatch.amount, true, undefined, context.userId, {
          societyId,
          transaction: tx,
          payment: exactMatch,
        })))) continue;
        usedPaymentIds.add(exactMatch.id);
        usedTransactionIds.add(tx.id);
        matched++;
        continue;
      }

      // Passe 2 : montant exact + date ±3 jours ; à défaut, un seul
      // règlement de compte rendu à un centime près (même fenêtre de dates).
      const nearDate = (p: (typeof payments)[number]) =>
        Math.abs(tx.transactionDate.getTime() - new Date(p.paidAt).getTime()) / (1000 * 60 * 60 * 24) <= 3;
      const free = payments.filter((p) => !usedPaymentIds.has(p.id));
      const exactNear = free.find((p) => sameCents(p.amount, tx.amount) && nearDate(p));
      const toleratedNear = exactNear
        ? []
        : free.filter((p) => isReportPayment(p) && withinOneCent(p.amount, tx.amount) && nearDate(p));
      const approxMatch = exactNear ?? (toleratedNear.length === 1 ? toleratedNear[0] : undefined);

      if (approxMatch) {
        if (!(await reconcileOrSkipConflict(() => createReconciliationRecord(tx.id, approxMatch.id, approxMatch.amount, true, undefined, context.userId, {
          societyId,
          transaction: tx,
          payment: approxMatch,
        })))) continue;
        usedPaymentIds.add(approxMatch.id);
        usedTransactionIds.add(tx.id);
        matched++;
        continue;
      }

      // Passe 3 : montant NET attendu exact pour baux en gestion tiers ; à
      // défaut, un seul règlement de compte rendu à un centime près.
      const netCandidates = payments.filter(
        (p) => !usedPaymentIds.has(p.id) && p.invoice?.isThirdPartyManaged && p.invoice?.expectedNetAmount,
      );
      const exactNet = netCandidates.find((p) => sameCents(p.invoice!.expectedNetAmount!, tx.amount));
      const toleratedNet = exactNet
        ? []
        : netCandidates.filter((p) => isReportPayment(p) && withinOneCent(p.invoice!.expectedNetAmount!, tx.amount));
      const netMatch = exactNet ?? (toleratedNet.length === 1 ? toleratedNet[0] : undefined);

      if (netMatch) {
        if (!(await reconcileOrSkipConflict(() => createReconciliationRecord(tx.id, netMatch.id, netMatch.amount, true, undefined, context.userId, {
          societyId,
          transaction: tx,
          payment: netMatch,
        })))) continue;
        usedPaymentIds.add(netMatch.id);
        usedTransactionIds.add(tx.id);
        matched++;
        continue;
      }

      // Passe 4 : match unique par montant exact — SANS contrainte de date.
      // Couvre le cas où le lettrage comptable a été fait avant/après l'import
      // bancaire (paidAt éloigné du virement réel). Sécurité anti-collision :
      // on n'auto-lie que si UN SEUL payment restant a ce montant exact,
      // sinon la situation est ambigüe et on laisse la main à l'utilisateur.
      const sameAmountMatches = payments.filter((p) => {
        if (usedPaymentIds.has(p.id)) return false;
        return sameCents(p.amount, tx.amount);
      });
      // Groupes d'un même compte rendu de même somme (passe 5), cherchés
      // avant : un virement qui correspond à la fois à un règlement seul et à
      // un groupe est ambigu, rien n'est rapproché d'office.
      const remaining = payments.filter((p) => !usedPaymentIds.has(p.id));
      const matchingGroups = reportPaymentGroupsMatching(remaining, tx.amount);
      if (sameAmountMatches.length >= 1 && matchingGroups.length >= 1) continue;
      if (sameAmountMatches.length === 1) {
        const uniqueMatch = sameAmountMatches[0];
        if (!(await reconcileOrSkipConflict(() => createReconciliationRecord(tx.id, uniqueMatch.id, uniqueMatch.amount, true, undefined, context.userId, {
          societyId,
          transaction: tx,
          payment: uniqueMatch,
        })))) continue;
        usedPaymentIds.add(uniqueMatch.id);
        usedTransactionIds.add(tx.id);
        matched++;
        continue;
      }

      // Passe 5 : virement d'une agence pour un compte rendu réparti entre
      // titulaires (une facture par segment) — les règlements d'un même compte
      // rendu (même bail, même référence « CRG … ») dont la somme égale le
      // virement sont rapprochés ensemble, tout ou rien. Un seul groupe
      // possible, sinon la main est laissée à l'utilisateur. Les règlements
      // agence sont déjà exclus de la liste.
      const group = matchingGroups.length === 1 ? matchingGroups[0]! : null;
      if (group) {
        if (!(await reconcileOrSkipConflict(
          () => createGroupedReconciliation(societyId, tx, group, context.userId),
        ))) continue;
        for (const p of group) usedPaymentIds.add(p.id);
        usedTransactionIds.add(tx.id);
        matched++;
      }
    }

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "BankAccount",
      entityId: bankAccountId,
      details: { action: "auto_reconcile", matched },
    });

    revalidatePath("/banque");
    revalidatePath(`/banque/${bankAccountId}`);
    revalidatePath(`/banque/${bankAccountId}/rapprochement`);
    revalidatePath("/comptabilite");
    revalidatePath("/facturation");
    revalidatePath("/locataires");
    revalidateSocietyAnalytics(societyId);
    // En auto, on ne connaît pas la liste exacte des locataires impactés —
    // on invalide le segment /locataires/[id] en entier pour que chaque fiche
    // locataire soit re-fetchée au prochain rendu.
    revalidatePath("/locataires/[id]", "page");
    revalidateSocietyAnalytics(societyId);

    return { success: true, data: { matched } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    if (error instanceof NoOpenFiscalYearError) return { success: false, error: error.message };
    if (error instanceof ClosedFiscalYearError) return { success: false, error: error.message };
    if (error instanceof PaymentConflictError) return { success: false, error: error.message };
    if (error instanceof JournalBalanceError) return { success: false, error: error.message };
    console.error("[autoReconcile]", error);
    return { success: false, error: "Erreur lors du rapprochement automatique" };
  }
}

// ─── Rapprochement manuel ─────────────────────────────────────────────────────

export async function manualReconcile(
  societyId: string,
  input: BankReconciliationInput
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "banque", permission: "write" });

    const parsed = bankReconciliationSchema.safeParse(input);
    if (!parsed.success) {
      return { success: false, error: parsed.error.errors.map((e) => e.message).join(", ") };
    }

    const transaction = await prisma.bankTransaction.findFirst({
      where: {
        id: parsed.data.transactionId,
        isReconciled: false,
        bankAccount: { societyId },
      },
      include: {
        bankAccount: {
          select: { id: true, bankName: true, accountName: true },
        },
      },
    });
    if (!transaction) return { success: false, error: "Transaction introuvable ou déjà rapprochée" };
    if (transaction.amount <= 0) {
      return { success: false, error: "Un paiement locataire doit être rapproché avec une transaction bancaire créditrice" };
    }

    const payment = await prisma.payment.findFirst({
      where: {
        id: parsed.data.paymentId,
        invoice: { societyId },
      },
      include: {
        invoice: {
          select: {
            id: true,
            isThirdPartyManaged: true,
            expectedNetAmount: true,
            managementFeeTTC: true,
          },
        },
      },
    });
    if (!payment) return { success: false, error: "Paiement introuvable" };
    if (payment.collectedByAgency) {
      return {
        success: false,
        error: "Ce règlement correspond à la part retenue par l'agence : aucune somme n'est arrivée en banque, il ne se rapproche pas",
      };
    }
    // Montant exact ; un centime d'écart n'est toléré que pour le règlement
    // d'un compte rendu encaissé par l'agence (net ajusté par l'arrondi).
    const sameAmount = toCents(transaction.amount) === toCents(payment.amount);
    const toleratedReport = !sameAmount
      && withinOneCent(transaction.amount, payment.amount)
      && (await agencyCollectedInvoiceIds(prisma, societyId, [{ payment: { invoice: payment.invoice } }])).size > 0;
    if (!sameAmount && !toleratedReport) {
      return { success: false, error: "Le montant de la transaction ne correspond pas au paiement sélectionné" };
    }

    await prisma.$transaction(async (tx) => {
      await reserveSinglePayment(tx, societyId, transaction, payment.id, payment.amount, payment.invoiceId);
      await tx.bankReconciliation.create({
        data: {
          transactionId: parsed.data.transactionId,
          paymentId: parsed.data.paymentId,
          amount: payment.amount,
          isValidated: true,
          validatedAt: new Date(),
          validatedBy: context.userId,
          notes: parsed.data.notes ?? null,
        },
      });
      const journalEntryId = await resolvePaymentReconciliationJournalEntry(
        tx,
        societyId,
        transaction,
        { id: payment.id, amount: payment.amount, invoice: payment.invoice }
      );
      await tx.bankTransaction.update({
        where: { id: parsed.data.transactionId },
        data: { isReconciled: true, journalEntryId },
      });
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "BankReconciliation",
      entityId: parsed.data.transactionId,
      details: { transactionId: parsed.data.transactionId, paymentId: parsed.data.paymentId, journalType: "BQUE" },
    });

    revalidatePath(`/banque/${transaction.bankAccountId}/rapprochement`);
    revalidatePath(`/banque/${transaction.bankAccountId}`);
    revalidatePath("/comptabilite");
    revalidatePath("/facturation");
    revalidatePath("/locataires");
    revalidateSocietyAnalytics(societyId);
    if (payment.invoiceId) {
      const invoice = await prisma.invoice.findUnique({
        where: { id: payment.invoiceId },
        select: { tenantId: true },
      });
      if (invoice?.tenantId) {
        revalidatePath(`/locataires/${invoice.tenantId}`);
      }
    }

    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    if (error instanceof NoOpenFiscalYearError) return { success: false, error: error.message };
    if (error instanceof ClosedFiscalYearError) return { success: false, error: error.message };
    if (error instanceof PaymentConflictError) return { success: false, error: error.message };
    if (error instanceof JournalBalanceError) return { success: false, error: error.message };
    if (error instanceof BankEntryConflictError) return { success: false, error: error.message };
    console.error("[manualReconcile]", error);
    return { success: false, error: "Erreur lors du rapprochement" };
  }
}

// ─── Annuler un rapprochement ─────────────────────────────────────────────────

/**
 * Rapprochement manuel d'un virement avec plusieurs règlements existants dont
 * la somme égale le virement (virement d'une agence pour un compte rendu
 * réparti entre titulaires, ou pour plusieurs baux) : tout ou rien, sous les
 * verrous de `createGroupedReconciliation`. La part gardée par l'agence n'est
 * jamais acceptée.
 */
export async function manualReconcileGroup(
  societyId: string,
  input: { transactionId: string; paymentIds: string[] },
): Promise<ActionResult<{ reconciled: number }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "banque", permission: "write" });
    const paymentIds = [...new Set(input.paymentIds ?? [])].filter((id) => typeof id === "string" && id.length > 0);
    if (paymentIds.length < 2) {
      return { success: false, error: "Cochez au moins deux règlements, ou rapprochez un règlement seul avec le bouton de sa ligne" };
    }
    if (paymentIds.length > 50) return { success: false, error: "Au plus 50 règlements par virement" };

    const transaction = await prisma.bankTransaction.findFirst({
      where: { id: input.transactionId, isReconciled: false, bankAccount: { societyId } },
      include: { bankAccount: { select: { id: true, bankName: true, accountName: true } } },
    });
    if (!transaction) return { success: false, error: "Transaction introuvable ou déjà rapprochée" };
    if (transaction.amount <= 0) {
      return { success: false, error: "Des règlements locataires se rapprochent d'une transaction bancaire créditrice" };
    }
    const payments = await prisma.payment.findMany({
      where: { id: { in: paymentIds }, invoice: { societyId } },
      include: { invoice: { select: { id: true, isThirdPartyManaged: true, managementFeeTTC: true } } },
    });
    if (payments.length !== paymentIds.length) return { success: false, error: "Règlement introuvable" };
    if (payments.some((p) => p.collectedByAgency)) {
      return {
        success: false,
        error: "La part retenue par l'agence ne se rapproche pas : aucune somme n'est arrivée en banque",
      };
    }
    if (payments.some((p) => p.isReconciled)) return { success: false, error: "Un des règlements est déjà rapproché" };
    if (!sumMatchesAmount(payments, transaction.amount)) {
      return { success: false, error: "La somme des règlements cochés ne correspond pas au montant du virement" };
    }

    await createGroupedReconciliation(societyId, transaction, payments, context.userId);

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "BankReconciliation",
      entityId: transaction.id,
      details: { action: "manual_reconcile_group", paymentIds, journalType: "BQUE" },
    });
    revalidatePath(`/banque/${transaction.bankAccountId}/rapprochement`);
    revalidatePath(`/banque/${transaction.bankAccountId}`);
    revalidatePath("/comptabilite");
    revalidatePath("/facturation");
    revalidatePath("/locataires");
    revalidateSocietyAnalytics(societyId);
    return { success: true, data: { reconciled: payments.length } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    if (error instanceof NoOpenFiscalYearError) return { success: false, error: error.message };
    if (error instanceof ClosedFiscalYearError) return { success: false, error: error.message };
    if (error instanceof PaymentConflictError) return { success: false, error: error.message };
    if (error instanceof BankEntryConflictError) return { success: false, error: error.message };
    if (error instanceof JournalBalanceError) return { success: false, error: error.message };
    console.error("[manualReconcileGroup]", error);
    return { success: false, error: "Erreur lors du rapprochement" };
  }
}

/**
 * Supprime les écritures `payment:<id>` (part gardée par l'agence, honoraires
 * contre 411) des règlements agence retirés : exercice FOR SHARE, puis
 * écritures, puis lignes verrouillés ; brouillon non lettré seulement, sinon
 * refus (PaymentConflictError) et toute l'annulation est abandonnée.
 */
async function deleteAgencyShareEntries(
  tx: Prisma.TransactionClient,
  societyId: string,
  agencyPaymentIds: string[],
  alsoLockEntryIds: string[] = [],
): Promise<void> {
  if (agencyPaymentIds.length === 0) return;
  const entries = (await tx.journalEntry.findMany({
    where: { societyId, reference: { in: agencyPaymentIds.map((id) => `payment:${id}`) } },
    select: { id: true },
  })) ?? [];
  const ids = entries.map((e) => e.id);
  if (ids.length === 0) return;
  const refusal = new PaymentConflictError(
    "Annulation impossible : l'écriture des honoraires gardés par l'agence sur cette facture est validée, clôturée ou lettrée. Dévalidez-la ou retirez son lettrage, puis recommencez.",
  );
  const all = [...new Set([...ids, ...alsoLockEntryIds])];
  try {
    // Un seul appel : exercices FOR SHARE, puis toutes les écritures (triées),
    // puis toutes leurs lignes.
    await lockDraftJournalEntries(tx, societyId, all, "supprimer");
  } catch (error) {
    if (error instanceof JournalEntryNotEditableError) {
      const states = (await tx.journalEntry.findMany({
        where: { id: { in: ids } },
        select: { id: true, status: true, isValidated: true, fiscalYearId: true, fiscalYear: { select: { isClosed: true } } },
      })) ?? [];
      if (states.some((e) => e.status !== "BROUILLON" || e.isValidated || e.fiscalYear?.isClosed)) throw refusal;
    }
    throw error;
  }
  await lockEntryLines(tx, all);
  try {
    await assertEntriesNotLettered(tx, ids);
  } catch (error) {
    if (error instanceof LetteredLineError) throw refusal;
    throw error;
  }
  const deleted = await tx.journalEntry.deleteMany({ where: { id: { in: ids }, societyId, status: "BROUILLON" } });
  if (deleted.count !== ids.length) {
    throw new JournalEntryNotEditableError("Impossible d'annuler le rapprochement : l'écriture des honoraires de l'agence a changé entre-temps. Rechargez la page.");
  }
}

export async function unreconcile(
  societyId: string,
  reconciliationId: string
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "banque", permission: "write" });

    const reconciliation = await prisma.bankReconciliation.findFirst({
      where: {
        id: reconciliationId,
        transaction: { bankAccount: { societyId } },
      },
      include: {
        transaction: {
          include: {
            journalEntry: {
              include: {
                fiscalYear: { select: { isClosed: true } },
              },
            },
            reconciliations: { select: { id: true } },
          },
        },
        payment: {
          select: {
            id: true,
            createdAt: true,
            notes: true,
            invoice: {
              select: {
                id: true,
                tenantId: true,
                status: true,
                totalTTC: true,
                dueDate: true,
                sentAt: true,
                isThirdPartyManaged: true,
                expectedNetAmount: true,
                creditNotes: INVOICE_REMAINING_DUE_SELECT.creditNotes,
              },
            },
            reconciliations: { select: { id: true } },
          },
        },
      },
    });
    if (!reconciliation) return { success: false, error: "Rapprochement introuvable" };

    // Paiement créé par le rapprochement lui-même (« Rapprocher avec une
    // facture » / ventilation) : l'annulation le supprime, sinon la facture
    // resterait considérée comme payée. L'origine est EXPLICITE (anomalie A09,
    // 17/12/2026) : marqueur RECONCILIATION_PAYMENT_NOTE posé à la création,
    // jamais déduite d'un écart de temps (un paiement carte rapproché une
    // minute après sa création était supprimé). Sans marqueur (paiement carte,
    // chèque, saisie manuelle, paiement historique), le paiement est seulement
    // détaché de la transaction.
    const payment = reconciliation.payment;
    const ownPaymentEntry = await prisma.journalEntry.findFirst({
      where: { societyId, reference: `payment:${payment.id}` },
      select: { id: true },
    });
    const deleteAutoPayment =
      !ownPaymentEntry
      && payment.notes === RECONCILIATION_PAYMENT_NOTE
      && payment.reconciliations.length <= 1;

    const linkedJournalEntry = reconciliation.transaction.journalEntry;
    // Écriture propre du paiement rattachée à la transaction (paiement saisi à
    // la main puis rapproché) : elle constate l'encaissement et survit à
    // l'annulation du rapprochement — on la détache sans la supprimer.
    const linkedIsOwnPaymentEntry =
      Boolean(ownPaymentEntry) && linkedJournalEntry?.id === ownPaymentEntry?.id;
    if (linkedJournalEntry && !linkedIsOwnPaymentEntry) {
      if (
        linkedJournalEntry.isValidated ||
        linkedJournalEntry.status === "VALIDEE" ||
        linkedJournalEntry.status === "CLOTUREE"
      ) {
        return { success: false, error: "Impossible d'annuler un rapprochement dont l'écriture comptable est validée ou clôturée" };
      }
      if (linkedJournalEntry.fiscalYear?.isClosed) {
        return { success: false, error: "Impossible d'annuler un rapprochement dont l'écriture appartient à un exercice clos" };
      }
    }

    let groupSize = 1;
    await prisma.$transaction(async (tx) => {
      const locked = await lockBankTransaction(tx, reconciliation.transactionId);
      if ((locked.journalEntryId ?? null) !== (reconciliation.transaction.journalEntryId ?? null)) {
        throw new PaymentConflictError("La transaction a été modifiée entre-temps : rechargez la page.");
      }
      // Rapprochement groupé (un virement, plusieurs règlements) : tout le
      // groupe est annulé d'un coup — un groupe à moitié défait laissait la
      // transaction « non rapprochée » avec un rapprochement restant, et le
      // virement entier attribué au seul locataire restant.
      const group = reconciliation.notes === GROUPED_RECONCILIATION_NOTE
        ? await tx.bankReconciliation.findMany({
            where: { transactionId: reconciliation.transactionId, notes: GROUPED_RECONCILIATION_NOTE },
            select: { id: true, paymentId: true, payment: { select: { invoiceId: true } } },
          })
        : [];
      // Factures verrouillées juste après la transaction bancaire (même ordre
      // que reconcileWithInvoice, reconcileWithStatement) et avant de relire
      // leurs règlements : une saisie manuelle simultanée (`recordPayment`,
      // facture FOR UPDATE) attend, ou est attendue, au lieu de solder la
      // facture sur un règlement en cours de suppression.
      await lockInvoices(tx, [
        payment.invoice.id,
        ...(group ?? []).map((g) => g.payment?.invoiceId).filter((id): id is string => Boolean(id)),
      ]);
      if (group.length > 1) {
        groupSize = group.length;
        await tx.bankReconciliation.deleteMany({ where: { id: { in: group.map((g) => g.id) } } });
        await tx.payment.updateMany({
          where: { id: { in: group.map((g) => g.paymentId) } },
          data: { isReconciled: false },
        });
      } else {
        await tx.bankReconciliation.delete({ where: { id: reconciliationId } });
      }
      if (deleteAutoPayment) {
        await tx.payment.delete({ where: { id: payment.id } });
        // Statut relu sous verrou (une saisie a pu le changer avant le verrou).
        const current = await tx.invoice.findFirst({ where: { id: payment.invoice.id }, select: { status: true } });
        const invoice = { ...payment.invoice, status: current?.status ?? payment.invoice.status };
        const remaining = await tx.payment.findMany({
          where: { invoiceId: invoice.id },
          select: { id: true, amount: true, collectedByAgency: true },
        });
        // Part gardée par l'agence exclue : l'objectif d'une facture en gestion
        // de tiers est le net. Facture qui n'est plus soldée par le net : le
        // règlement agence créé à ce moment-là est retiré avec elle.
        const paid = (remaining ?? []).reduce((sum, p) => sum + (p.collectedByAgency ? 0 : p.amount), 0);
        const target =
          (invoice.isThirdPartyManaged && invoice.expectedNetAmount
            ? invoice.expectedNetAmount
            : invoice.totalTTC) - invoiceCreditedAmount(invoice);
        if (invoice.isThirdPartyManaged && paid < target - 0.01 && (remaining ?? []).some((p) => p.collectedByAgency)) {
          const agencyIds = (remaining ?? []).filter((p) => p.collectedByAgency).map((p) => p.id);
          // Compatibilité (« Honoraires à la fin ») : règlement agence sans
          // écriture d'honoraires parce que l'écriture de banque d'un AUTRE
          // virement les porte (ancienne règle). Retirer la part de l'agence
          // laisserait ces honoraires au 411 : refus, ce virement-là s'annule
          // d'abord (ses honoraires partent avec son écriture).
          const agencyEntries = await tx.journalEntry.count({
            where: { societyId, reference: { in: agencyIds.map((id) => `payment:${id}`) } },
          });
          if (!agencyEntries) {
            const legacy = await legacyBankEntryWithFees(tx, societyId, invoice.id, {
              excludeBankTransactionId: reconciliation.transactionId,
            });
            if (legacy) {
              throw new PaymentConflictError(
                `Annulation impossible : les honoraires de cette facture sont portés par l'écriture du virement du ${legacy.transactionDate.toLocaleDateString("fr-FR", { timeZone: "Europe/Paris" })}. Annulez d'abord le rapprochement de ce virement, puis recommencez.`,
              );
            }
          }
          // Son écriture d'honoraires (`payment:<id>`, créée avec elle quand la
          // facture a été soldée) part avec elle, dans la même transaction.
          await deleteAgencyShareEntries(
            tx,
            societyId,
            agencyIds,
            // Écriture de banque verrouillée dans le même appel (exercices,
            // écritures, puis lignes), avant d'être supprimée plus bas.
            locked.journalEntryId && !linkedIsOwnPaymentEntry ? [locked.journalEntryId] : [],
          );
          await tx.payment.deleteMany({ where: { invoiceId: invoice.id, collectedByAgency: true } });
        }
        const status: InvoiceStatus =
          paid >= target - 0.01
            ? "PAYE"
            : paid > 0.01
              ? "PARTIELLEMENT_PAYE"
              : invoice.dueDate < new Date()
                ? "EN_RETARD"
                : invoice.sentAt
                  ? "ENVOYEE"
                  : "VALIDEE";
        if (status !== invoice.status) {
          await tx.invoice.update({ where: { id: invoice.id }, data: { status } });
        }
      } else {
        await tx.payment.update({
          where: { id: reconciliation.paymentId },
          data: { isReconciled: false },
        });
      }

      // Statut recalculé d'après ce qui reste affecté (anomalie A10,
      // 17/12/2026) : un virement ventilé dont on retire une affectation n'est
      // plus « intégralement rapproché » et revient dans la file à traiter. Les
      // trop-perçus explicites (reprises BANK_RECONCILIATION) sont retirés avec
      // la clôture : ils seront recalculés à la prochaine clôture.
      const [reconciledLeft, adjustmentsLeft] = await Promise.all([
        tx.bankReconciliation.aggregate({
          where: { transactionId: reconciliation.transactionId },
          _sum: { amount: true },
        }),
        tx.tenantBalanceAdjustment.findMany({
          where: {
            reconciledBankTransactionId: reconciliation.transactionId,
            isReconciled: true,
            source: { not: "BANK_RECONCILIATION" },
          },
          select: { amount: true },
        }),
      ]);
      const stillAllocated = roundCents(
        Number(reconciledLeft?._sum?.amount ?? 0)
          + (adjustmentsLeft ?? []).reduce((sum, a) => sum + Math.abs(Number(a.amount)), 0),
      );
      const stillFull = stillAllocated >= Math.abs(locked.amount) - 0.01;

      if (!stillFull || linkedIsOwnPaymentEntry) {
        await tx.bankTransaction.update({
          where: { id: reconciliation.transactionId },
          data: { isReconciled: false, journalEntryId: null },
        });
        if (locked.journalEntryId && !linkedIsOwnPaymentEntry) {
          // Exercice puis écriture verrouillés, statut relu (relecture R4,
          // audit A313) : une écriture validée entre-temps n'est pas supprimée.
          await lockDraftJournalEntries(tx, societyId, [locked.journalEntryId], "supprimer");
          // A136 : une écriture lettrée ne se supprime pas.
          await assertEntriesNotLettered(tx, [locked.journalEntryId]);
          // Filet A118 : une dotation d'amortissement liée ne reste jamais « POSTED » sans écriture.
          await releaseDepreciationLinesForEntries(tx, [locked.journalEntryId]);
          const deleted = await tx.journalEntry.deleteMany({
            where: { id: locked.journalEntryId, societyId, status: "BROUILLON" },
          });
          if (deleted.count !== 1) {
            throw new JournalEntryNotEditableError("Impossible d'annuler le rapprochement : son écriture a changé entre-temps. Rechargez la page.");
          }
        }
        // Si la suppression annule un trop-perçu, retirer l'éventuel ajustement
        await tx.tenantBalanceAdjustment.deleteMany({
          where: {
            reconciledBankTransactionId: reconciliation.transactionId,
            source: "BANK_RECONCILIATION",
          },
        });
      }
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "DELETE",
      entity: "BankReconciliation",
      entityId: reconciliationId,
      details: {
        paymentId: payment.id,
        invoiceId: payment.invoice.id,
        paymentDeleted: deleteAutoPayment,
        groupSize,
      },
    });

    revalidatePath(`/banque/${reconciliation.transaction.bankAccountId}/rapprochement`);
    revalidatePath(`/banque/${reconciliation.transaction.bankAccountId}`);
    revalidatePath("/comptabilite");
    revalidatePath("/facturation");
    revalidatePath("/locataires");
    revalidateSocietyAnalytics(societyId);

    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    if (error instanceof NoOpenFiscalYearError) return { success: false, error: error.message };
    if (error instanceof ClosedFiscalYearError) return { success: false, error: error.message };
    if (error instanceof PaymentConflictError) return { success: false, error: error.message };
    if (error instanceof JournalBalanceError) return { success: false, error: error.message };
    if (error instanceof LetteredLineError) return { success: false, error: error.message };
    if (error instanceof JournalEntryNotEditableError) return { success: false, error: error.message };
    console.error("[unreconcile]", error);
    return { success: false, error: "Erreur lors de l'annulation" };
  }
}

// ─── Générer une écriture comptable ──────────────────────────────────────────

type TransactionForJournalGeneration = Omit<
  Parameters<typeof createBankJournalEntryForTransaction>[2],
  "reconciliations"
> & {
  reconciliations: Array<{ payment: { id: string; invoice: { isThirdPartyManaged: boolean; managementFeeTTC?: number | null } | null } | null }>;
};

/**
 * Écriture BQUE d'une transaction sans écriture : si elle est rapprochée d'un
 * seul paiement qui a déjà son écriture d'encaissement (saisie manuelle), cette
 * écriture est rattachée au lieu d'en créer une seconde (anomalie B2).
 */
async function linkOrCreateBankJournalEntry(
  societyId: string,
  transaction: TransactionForJournalGeneration
): Promise<string> {
  const payments = transaction.reconciliations
    .map((r) => r.payment)
    .filter((p): p is NonNullable<typeof p> => Boolean(p));
  if (payments.length === 1) {
    const ownEntry = await findOwnPaymentJournalEntry(prisma, societyId, payments[0].id);
    if (ownEntry) {
      return prisma.$transaction(async (tx) => {
        const entryId = await resolvePaymentReconciliationJournalEntry(tx, societyId, transaction, payments[0]);
        await tx.bankTransaction.update({ where: { id: transaction.id }, data: { journalEntryId: entryId } });
        return entryId;
      });
    }
  }
  // Création ET liaison dans une transaction (relecture R5) : l'exercice y est
  // verrouillé FOR SHARE jusqu'à l'écriture ; la transaction bancaire est
  // relue sous verrou (une écriture déjà liée entre-temps est reprise).
  return prisma.$transaction(async (tx) => {
    const locked = await lockBankTransaction(tx, transaction.id);
    if (locked.journalEntryId) return locked.journalEntryId;
    return createBankJournalEntryForTransaction(tx, societyId, transaction);
  });
}

export async function generateJournalEntry(
  societyId: string,
  transactionId: string
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "banque", permission: "write" });

    const transaction = await prisma.bankTransaction.findFirst({
      where: { id: transactionId, bankAccount: { societyId } },
      include: {
        reconciliations: {
          include: {
            payment: { include: { invoice: true } },
          },
        },
        bankAccount: true,
      },
    });
    if (!transaction) return { success: false, error: "Transaction introuvable" };
    if (transaction.journalEntryId) {
      return { success: true, data: { id: transaction.journalEntryId } };
    }
    if (Math.abs(transaction.amount) <= 0.01) {
      return { success: false, error: "Impossible de générer une écriture bancaire pour un montant nul" };
    }

    const amount = Math.abs(transaction.amount);
    const isIncome = transaction.amount > 0;
    const entryId = await linkOrCreateBankJournalEntry(societyId, transaction);

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "JournalEntry",
      entityId: entryId,
      details: { transactionId, amount, type: isIncome ? "recette" : "depense" },
    });

    revalidatePath("/comptabilite");
    revalidatePath(`/banque/${transaction.bankAccountId}`);
    revalidatePath(`/banque/${transaction.bankAccountId}/rapprochement`);
    return { success: true, data: { id: entryId } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    if (error instanceof NoOpenFiscalYearError) return { success: false, error: error.message };
    if (error instanceof ClosedFiscalYearError) return { success: false, error: error.message };
    if (error instanceof PaymentConflictError) return { success: false, error: error.message };
    if (error instanceof JournalBalanceError) return { success: false, error: error.message };
    console.error("[generateJournalEntry]", error);
    return { success: false, error: "Erreur lors de la génération de l'écriture" };
  }
}

export async function generateMissingBankJournalEntries(
  societyId: string,
  bankAccountId?: string
): Promise<ActionResult<{ generated: number; skipped: number }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "banque", permission: "write" });

    const transactions = await prisma.bankTransaction.findMany({
      where: {
        ...(bankAccountId ? { bankAccountId } : {}),
        journalEntryId: null,
        bankAccount: { societyId },
      },
      include: {
        reconciliations: {
          include: {
            payment: { include: { invoice: true } },
          },
        },
        bankAccount: true,
      },
      orderBy: { transactionDate: "asc" },
      take: 250,
    });

    let generated = 0;
    let skipped = 0;

    for (const transaction of transactions) {
      if (Math.abs(transaction.amount) <= 0.01) {
        skipped += 1;
        continue;
      }

      try {
        await linkOrCreateBankJournalEntry(societyId, transaction);
      } catch (error) {
        if (!(error instanceof BankEntryConflictError)) throw error;
        skipped += 1;
        continue;
      }
      generated += 1;
    }

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "JournalEntry",
      entityId: bankAccountId ?? "missing-bank-journal-entries",
      details: {
        action: "bulk_generate_missing_bque",
        bankAccountId: bankAccountId ?? null,
        generated,
        skipped,
        scanned: transactions.length,
      },
    });

    revalidatePath("/banque");
    revalidatePath("/banque/controle-comptable");
    revalidatePath("/comptabilite");
    revalidateSocietyAnalytics(societyId);
    if (bankAccountId) {
      revalidatePath(`/banque/${bankAccountId}`);
      revalidatePath(`/banque/${bankAccountId}/rapprochement`);
    }

    return { success: true, data: { generated, skipped } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    if (error instanceof NoOpenFiscalYearError) return { success: false, error: error.message };
    if (error instanceof ClosedFiscalYearError) return { success: false, error: error.message };
    if (error instanceof PaymentConflictError) return { success: false, error: error.message };
    if (error instanceof JournalBalanceError) return { success: false, error: error.message };
    console.error("[generateMissingBankJournalEntries]", error);
    return { success: false, error: "Erreur lors de la génération des écritures BQUE manquantes" };
  }
}

// ─── Rapprochement avec une facture fournisseur ─────────────────────────────

export async function reconcileWithSupplierInvoice(
  societyId: string,
  transactionId: string,
  supplierInvoiceId: string
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "banque", permission: "write" });

    const [transaction, invoice] = await Promise.all([
      prisma.bankTransaction.findFirst({
        where: { id: transactionId, bankAccount: { societyId }, isReconciled: false },
        include: {
          bankAccount: {
            select: { id: true, bankName: true, accountName: true },
          },
        },
      }),
      prisma.supplierInvoice.findFirst({
        where: { id: supplierInvoiceId, societyId },
      }),
    ]);
    if (!transaction) return { success: false, error: "Transaction introuvable ou déjà rapprochée" };
    if (!invoice) return { success: false, error: "Facture fournisseur introuvable" };
    if (transaction.amount >= 0) {
      return { success: false, error: "Une facture fournisseur doit être rapprochée avec une transaction bancaire débitrice" };
    }
    if (invoice.amountTTC == null || -moneyCents(transaction.amount) !== moneyCents(invoice.amountTTC)) {
      return { success: false, error: "Le montant de la transaction ne correspond pas à la facture fournisseur sélectionnée" };
    }
    if (invoice.paymentStatus === "PENDING") {
      return { success: false, error: "Paiement en cours. Vérifiez son exécution avant le rapprochement." };
    }
    if (!["VALIDATED", "PAID"].includes(invoice.status) || (invoice.bankAccountId && invoice.bankAccountId !== transaction.bankAccountId)) {
      return { success: false, error: "Statut ou compte de la facture incompatible" };
    }
    if (invoice.bankJournalEntryId) {
      const existingLinkedTransaction = await prisma.bankTransaction.findFirst({
        where: {
          journalEntryId: invoice.bankJournalEntryId,
          bankAccount: { societyId },
          id: { not: transactionId },
        },
        select: { id: true },
      });
      if (existingLinkedTransaction) {
        return { success: false, error: "Cette facture fournisseur est déjà rapprochée avec une autre transaction bancaire" };
      }
    }

    await prisma.$transaction(async (tx) => {
      let journalEntryId = transaction.journalEntryId ?? invoice.bankJournalEntryId;

      if (!journalEntryId) {
        const [compte401, compte512] = await Promise.all([
          upsertAccountingAccount(tx, societyId, buildSupplierAccountFallback(invoice)),
          upsertAccountingAccount(
            tx,
            societyId,
            transaction.bankAccount
              ? buildBankAccountFallback(transaction.bankAccount)
              : { code: "512000", label: "Banques", type: "5" }
          ),
        ]);

        const amount = roundCents(Math.abs(transaction.amount));
        // Variante stricte : throw NoOpenFiscalYearError si aucun exercice
        // n'est ouvert à la date de la transaction — catché au niveau de
        // l'action pour renvoyer un ActionResult explicite.
        const fiscalYearId = await requireOpenFiscalYearIdForDate(
          tx,
          societyId,
          transaction.transactionDate
        );
        const entry = await tx.journalEntry.create({
          data: {
            societyId,
            fiscalYearId,
            journalType: "BQUE",
            entryDate: transaction.transactionDate,
            piece: transaction.reference ?? undefined,
            label: `Règlement fournisseur - ${invoice.supplierName ?? transaction.label}`,
            reference: transaction.reference ?? undefined,
            status: "BROUILLON",
            lines: {
              create: balancedLines([
                {
                  accountId: compte401.id,
                  debit: amount,
                  credit: 0,
                  label: invoice.supplierName ?? transaction.label,
                },
                {
                  accountId: compte512.id,
                  debit: 0,
                  credit: amount,
                  label: transaction.label,
                },
              ]),
            },
          },
        });
        journalEntryId = entry.id;
      }

      await tx.bankTransaction.update({
        where: { id: transactionId, isReconciled: false, AND: { journalEntryId: transaction.journalEntryId } },
        data: { isReconciled: true, journalEntryId },
      });
      if (invoice.chargeId) {
        await tx.charge.update({
          where: { id: invoice.chargeId, societyId },
          data: { isPaid: true },
        });
      }
      await tx.supplierInvoice.update({
        where: { id: supplierInvoiceId, societyId, updatedAt: invoice.updatedAt, bankJournalEntryId: invoice.bankJournalEntryId },
        data: {
          status: "PAID",
          paymentStatus: "CONFIRMED",
          paymentExecutedAt: transaction.transactionDate,
          paymentReference: transaction.reference ?? invoice.paymentReference,
          bankAccountId: transaction.bankAccountId,
          bankJournalEntryId: journalEntryId,
        },
      });
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "SupplierInvoice",
      entityId: supplierInvoiceId,
      details: {
        action: "reconcile_supplier_invoice",
        transactionId,
        journalType: "BQUE",
      },
    });

    revalidatePath("/banque");
    revalidatePath(`/banque/${transaction.bankAccountId}`);
    revalidatePath(`/banque/${transaction.bankAccountId}/rapprochement`);
    revalidatePath("/banque/factures-fournisseurs");
    revalidatePath("/comptabilite");
    revalidateSocietyAnalytics(societyId);
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    if (error instanceof NoOpenFiscalYearError) return { success: false, error: error.message };
    if (error instanceof ClosedFiscalYearError) return { success: false, error: error.message };
    if (error instanceof PaymentConflictError) return { success: false, error: error.message };
    if (error instanceof JournalBalanceError) return { success: false, error: error.message };
    console.error("[reconcileWithSupplierInvoice]", error);
    return { success: false, error: "Erreur lors du rapprochement fournisseur" };
  }
}

// ─── Rapprochement avec une reprise de solde ─────────────────────────────────

// Ne jamais remplacer en silence une écriture liée. L'identifiant seul ne
// prouve ni l'imputation ni la concordance avec le mouvement de banque.
async function assertLinkedBankDraft(
  tx: Prisma.TransactionClient,
  societyId: string,
  movement: { id: string; bankAccountId: string; transactionDate: Date; reference: string | null; amount: number },
  entryId: string,
  fiscalYearId: string,
  expected: { accountId: string; debit: number; credit: number }[],
) {
  const conflict = () => new PaymentConflictError(
    "L’écriture bancaire liée ne correspond pas à ce rapprochement ou n’est plus modifiable. Vérifiez le journal avant de réessayer."
  );
  try {
    await lockDraftJournalEntries(tx, societyId, [entryId], "modifier");
  } catch (error) {
    if (error instanceof JournalEntryNotEditableError) throw conflict();
    throw error;
  }
  await lockEntryLines(tx, [entryId]);
  const current = await tx.bankTransaction.findFirst({
    where: {
      id: movement.id, bankAccountId: movement.bankAccountId, bankAccount: { societyId },
      amount: movement.amount, transactionDate: movement.transactionDate, reference: movement.reference,
      isReconciled: false, journalEntryId: entryId,
    },
    select: { id: true },
  });
  const entry = await tx.journalEntry.findFirst({
    where: {
      id: entryId, societyId, fiscalYearId, journalType: "BQUE", status: "BROUILLON",
      isValidated: false, validatedAt: null, entryDate: movement.transactionDate, reference: movement.reference,
    },
    select: { lines: { include: { account: { select: { societyId: true, isActive: true } } } } },
  });
  if (!current || !entry || entry.lines.length !== expected.length) throw conflict();
  const remaining = [...balancedLines(expected)];
  for (const line of entry.lines) {
    if (line.lettrage || line.letteringCode || line.letteredAt ||
        line.account.societyId !== societyId || !line.account.isActive) throw conflict();
    const i = remaining.findIndex(e => e.accountId === line.accountId &&
      moneyCents(e.debit) === moneyCents(line.debit) && moneyCents(e.credit) === moneyCents(line.credit));
    if (i < 0) throw conflict();
    remaining.splice(i, 1);
  }
}

async function assertTenantReceiptDraft(
  tx: Prisma.TransactionClient,
  societyId: string,
  transaction: Parameters<typeof assertLinkedBankDraft>[2] & {
    bankAccount: Parameters<typeof buildBankAccountFallback>[0];
  },
  entryId: string,
  fiscalYearId: string,
) {
  const bank = buildBankAccountFallback(transaction.bankAccount);
  const amount = roundCents(transaction.amount);
  // Même compte locataire que le générateur BQUE, sans réactiver
  // de compte inactif pour rendre un brouillon acceptable.
  const bankLedger = await tx.accountingAccount.findFirst({
    where: { societyId, code: bank.code, isActive: true }, select: { id: true },
  });
  const tenantLedger = await tx.accountingAccount.findFirst({
    where: { societyId, code: { startsWith: "411" }, isActive: true },
    orderBy: { code: "asc" }, select: { id: true },
  });
  if (!bankLedger || !tenantLedger) {
    throw new PaymentConflictError("Vérifiez les comptes de l’écriture bancaire liée avant de reprendre.");
  }
  await assertLinkedBankDraft(tx, societyId, transaction, entryId, fiscalYearId, [
    { accountId: bankLedger.id, debit: amount, credit: 0 },
    { accountId: tenantLedger.id, debit: 0, credit: amount },
  ]);
}

export async function reconcileWithBalanceAdjustment(
  societyId: string,
  transactionId: string,
  adjustmentId: string
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "banque", permission: "write" });

    const [transaction, adjustment] = await Promise.all([
      prisma.bankTransaction.findFirst({
        where: { id: transactionId, bankAccount: { societyId }, isReconciled: false },
        include: {
          bankAccount: { select: { id: true, bankName: true, accountName: true } },
          reconciliations: { select: { amount: true } },
        },
      }),
      prisma.tenantBalanceAdjustment.findFirst({
        where: { id: adjustmentId, societyId, isReconciled: false },
        include: { tenant: { select: { companyName: true, firstName: true, lastName: true } } },
      }),
    ]);

    if (!transaction) return { success: false, error: "Transaction introuvable ou déjà rapprochée" };
    if (!adjustment) return { success: false, error: "Reprise de solde introuvable" };
    if (transaction.amount <= 0) {
      return { success: false, error: "Une reprise de solde doit être rapprochée avec une transaction bancaire créditrice" };
    }
    // Reste à allouer sur la transaction = montant initial - BankReconciliation
    // existantes - reprises déjà rapprochées sur cette même tx.
    const alreadyAllocatedReconciliations = (transaction.reconciliations ?? []).reduce(
      (s, r) => s + r.amount,
      0
    );
    const otherAdjustments = await prisma.tenantBalanceAdjustment.aggregate({
      where: { societyId, reconciledBankTransactionId: transactionId, id: { not: adjustmentId } },
      _sum: { amount: true },
    });
    const alreadyAllocatedAdjustments = otherAdjustments._sum.amount ?? 0;
    const txRemaining = roundCents(
      transaction.amount - alreadyAllocatedReconciliations - alreadyAllocatedAdjustments
    );
    if (toCents(txRemaining) < toCents(adjustment.amount)) {
      return {
        success: false,
        error: `Solde restant de la transaction (${txRemaining.toFixed(2)} €) insuffisant pour cette reprise (${adjustment.amount.toFixed(2)} €).`,
      };
    }
    await prisma.$transaction(async (tx) => {
      // Verrou de la transaction, reste disponible relu sous verrou
      // (anomalies A03/A05, 17/12/2026) : rapprochements de factures et autres
      // reprises enregistrés entre-temps sont pris en compte.
      const locked = await lockBankTransaction(tx, transactionId);
      if (locked.isReconciled) throw new PaymentConflictError("Transaction introuvable ou déjà rapprochée");
      await tx.$queryRaw`SELECT id FROM "TenantBalanceAdjustment" WHERE id = ${adjustmentId} FOR UPDATE`;
      const stillOpen = await tx.tenantBalanceAdjustment.findFirst({
        where: { id: adjustmentId, societyId, isReconciled: false, amount: adjustment.amount, tenantId: adjustment.tenantId },
        select: { id: true },
      });
      if (!stillOpen) throw new PaymentConflictError("Reprise de solde introuvable ou déjà rapprochée");
      const consumed = await bankTransactionConsumed(tx, transactionId, { excludeAdjustmentId: adjustmentId });
      const remainingLocked = roundCents(locked.amount - consumed);
      if (toCents(remainingLocked) < toCents(adjustment.amount)) {
        throw new PaymentConflictError(
          `Solde restant de la transaction (${remainingLocked.toFixed(2)} €) insuffisant pour cette reprise (${adjustment.amount.toFixed(2)} €).`,
        );
      }
      const fullyConsumesTx = toCents(adjustment.amount) === toCents(remainingLocked);
      // Le journal BQUE n'est créé que si la transaction est entièrement
      // consommée (sinon on aurait plusieurs écritures partielles pour la
      // même tx, cf. reconcileWithInvoice).
      if (fullyConsumesTx) {
        const bank = buildBankAccountFallback(transaction.bankAccount);
        const fiscalYearId = await requireOpenFiscalYearIdForDate(tx, societyId, transaction.transactionDate);
        const amount = roundCents(locked.amount);
        const name = tenantDisplayName(adjustment.tenant);
        let entryId = locked.journalEntryId;
        if (entryId) {
          await assertTenantReceiptDraft(tx, societyId, transaction, entryId, fiscalYearId);
        } else {
          const compte512 = await upsertAccountingAccount(tx, societyId, bank);
          const compte411 = await ensureTenantAccount(tx, societyId);
          const entry = await tx.journalEntry.create({
            data: {
              societyId, fiscalYearId, journalType: "BQUE", entryDate: transaction.transactionDate,
              label: `${adjustment.label} - ${name}`, reference: transaction.reference,
              lines: { create: balancedLines([
                { accountId: compte512.id, debit: amount, credit: 0, label: transaction.label },
                { accountId: compte411.id, debit: 0, credit: amount, label: adjustment.label },
              ]) },
            },
          });
          entryId = entry.id;
        }
        await tx.bankTransaction.update({
          where: { id: transactionId, isReconciled: false, AND: { journalEntryId: locked.journalEntryId } },
          data: { isReconciled: true, journalEntryId: entryId },
        });
      }

      await tx.tenantBalanceAdjustment.update({
        where: { id: adjustmentId },
        data: {
          isReconciled: true,
          reconciledAt: new Date(),
          reconciledBankTransactionId: transactionId,
        },
      });
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "TenantBalanceAdjustment",
      entityId: adjustmentId,
      details: { transactionId, action: "reconcile_balance_adjustment", journalType: "BQUE" },
    });

    revalidatePath("/banque");
    revalidatePath(`/banque/${transaction.bankAccountId}/rapprochement`);
    revalidatePath("/comptabilite");
    revalidatePath("/locataires");
    revalidatePath(`/locataires/${adjustment.tenantId}`);
    revalidateSocietyAnalytics(societyId);

    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    if (error instanceof NoOpenFiscalYearError) return { success: false, error: error.message };
    if (error instanceof ClosedFiscalYearError) return { success: false, error: error.message };
    if (error instanceof PaymentConflictError) return { success: false, error: error.message };
    if (error instanceof JournalBalanceError) return { success: false, error: error.message };
    console.error("[reconcileWithBalanceAdjustment]", error);
    return { success: false, error: "Erreur lors du rapprochement" };
  }
}

// ─── Rapprochement avec une écriture BQUE existante ─────────────────────────

export async function reconcileWithJournalEntry(
  societyId: string,
  transactionId: string,
  journalEntryId: string
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "banque", permission: "write" });

    const [transaction, journalEntry] = await Promise.all([
      prisma.bankTransaction.findFirst({
        where: { id: transactionId, bankAccount: { societyId }, isReconciled: false },
      }),
      prisma.journalEntry.findFirst({
        where: { id: journalEntryId, societyId, journalType: "BQUE" },
        include: {
          bankTransaction: { select: { id: true } },
          lines: {
            select: {
              debit: true,
              credit: true,
              account: { select: { code: true, label: true } },
            },
          },
        },
      }),
    ]);

    if (!transaction) return { success: false, error: "Transaction introuvable ou déjà rapprochée" };
    if (!journalEntry) return { success: false, error: "Écriture BQUE introuvable" };
    if (journalEntry.bankTransaction) {
      return { success: false, error: "Cette écriture BQUE est déjà liée à une transaction bancaire" };
    }
    if (journalEntry.isValidated || journalEntry.status !== "BROUILLON") {
      return { success: false, error: "Seules les écritures BQUE en brouillon peuvent être rapprochées" };
    }

    const bankAmount = roundCents(
      journalEntry.lines.reduce((sum, line) => {
        if (!line.account.code.startsWith("512")) return sum;
        return sum + line.debit - line.credit;
      }, 0)
    );
    if (moneyCents(bankAmount) !== moneyCents(transaction.amount)) {
      return { success: false, error: "Le montant banque de l'écriture BQUE ne correspond pas à la transaction" };
    }

    await prisma.bankTransaction.update({
      where: { id: transactionId, isReconciled: false, AND: { journalEntryId: null } },
      data: { isReconciled: true, journalEntryId },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "BankTransaction",
      entityId: transactionId,
      details: {
        action: "reconcile_journal_entry",
        journalEntryId,
        journalType: "BQUE",
      },
    });

    revalidatePath("/banque");
    revalidatePath(`/banque/${transaction.bankAccountId}`);
    revalidatePath(`/banque/${transaction.bankAccountId}/rapprochement`);
    revalidatePath("/comptabilite");
    revalidateSocietyAnalytics(societyId);
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    if (error instanceof NoOpenFiscalYearError) return { success: false, error: error.message };
    if (error instanceof ClosedFiscalYearError) return { success: false, error: error.message };
    if (error instanceof PaymentConflictError) return { success: false, error: error.message };
    if (error instanceof JournalBalanceError) return { success: false, error: error.message };
    console.error("[reconcileWithJournalEntry]", error);
    return { success: false, error: "Erreur lors du rapprochement avec l'écriture BQUE" };
  }
}

// ─── Rapprochement avec une facture (crée le paiement auto) ──────────────────

export async function reconcileWithInvoice(
  societyId: string,
  transactionId: string,
  invoiceId: string,
  expectedAmount?:number
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "banque", permission: "write" });

    const [transaction, invoice, paidAgg] = await Promise.all([
      prisma.bankTransaction.findFirst({
        where: { id: transactionId, bankAccount: { societyId }, isReconciled: false },
        include: {
          reconciliations: { select: { amount: true } },
          bankAccount: { select: { id: true, bankName: true, accountName: true } },
        },
      }),
      prisma.invoice.findFirst({ where: { id: invoiceId, societyId }, include: { creditNotes: INVOICE_REMAINING_DUE_SELECT.creditNotes } }),
      prisma.payment.aggregate({ where: { invoiceId, invoice: { societyId } }, _sum: { amount: true } }),
    ]);
    if (!transaction) return { success: false, error: "Transaction introuvable ou déjà rapprochée" };
    if (!invoice) return { success: false, error: "Facture introuvable" };
    const invoiceError = nonReconcilableInvoiceError(invoice);
    if (invoiceError) return { success: false, error: invoiceError };
    if (transaction.amount <= 0) {
      return { success: false, error: "Une facture locataire doit être rapprochée avec une transaction bancaire créditrice" };
    }

    const paidSoFar = paidAgg._sum.amount ?? 0;
    // Contrôle rapide avant verrou (refait sous verrou ci-dessous).
    const targetAmountBeforeLock = (invoice.isThirdPartyManaged && invoice.expectedNetAmount
      ? invoice.expectedNetAmount
      : invoice.totalTTC) - invoiceCreditedAmount(invoice);
    if (Math.max(0, targetAmountBeforeLock - paidSoFar) <= 0.01) {
      return { success: false, error: "Cette facture est déjà soldée" };
    }
    // Reste à allouer sur la transaction (peut être < transaction.amount si déjà
    // ventilée) : rapprochements ET reprises de solde déjà soldées par ce
    // virement (anomalie A05 — une reprise de 400 € rapprochée consomme 400 €).
    const alreadyAllocatedOnTx = (transaction.reconciliations ?? []).reduce((s, r) => s + r.amount, 0);
    const txRemainingBeforeLock = round2(transaction.amount - alreadyAllocatedOnTx);
    if (toCents(txRemainingBeforeLock) <= 0) {
      return { success: false, error: "Cette transaction est déjà entièrement ventilée" };
    }

    // Verrou de la transaction puis de la facture, reste disponible et reste dû
    // relus sous verrou (anomalies A03/A05, 17/12/2026).
    const { newStatus, paymentId, previousStatus } = await prisma.$transaction(async (tx) => {
      const locked = await lockBankTransaction(tx, transactionId);
      if (locked.isReconciled) throw new PaymentConflictError("Transaction introuvable ou déjà rapprochée");
      await lockInvoices(tx, [invoiceId]);
      const consumed = await bankTransactionConsumed(tx, transactionId);
      const txRemaining = round2(locked.amount - consumed);
      if (toCents(txRemaining) <= 0) throw new PaymentConflictError("Cette transaction est déjà entièrement ventilée");
      const fresh = await tx.invoice.findFirst({
        where: { id: invoiceId, societyId },
        select: { ...INVOICE_REMAINING_DUE_SELECT, invoiceType: true, status: true },
      });
      if (!fresh) throw new PaymentConflictError("Facture introuvable");
      const freshError = nonReconcilableInvoiceError(fresh);
      if (freshError) throw new PaymentConflictError(freshError);
      const paidSoFar = (fresh.payments ?? []).reduce((sum, p) => sum + (p.amount ?? 0), 0);
      // Montant attendu net des avoirs émis rattachés (règle unique, src/lib/invoice-unpaid.ts).
      const targetAmount = (fresh.isThirdPartyManaged && fresh.expectedNetAmount
        ? fresh.expectedNetAmount
        : fresh.totalTTC) - invoiceCreditedAmount(fresh);
      const invoiceUnpaid = Math.max(0, targetAmount - paidSoFar);
      if (invoiceUnpaid <= 0.01) throw new PaymentConflictError("Cette facture est déjà soldée");
      if(expectedAmount!==undefined && (consumed!==0 || paidSoFar!==0 || txRemaining!==expectedAmount || round2(invoiceUnpaid)!==expectedAmount))
        throw new PaymentConflictError("Le montant a changé. Actualisez le pointage avant de valider.");
      // On ne surpaye jamais la facture, on n'alloue jamais plus que ce qu'il reste sur la tx.
      const allocAmount = round2(Math.min(txRemaining, invoiceUnpaid));
      const status = paidSoFar + allocAmount >= targetAmount - 0.01 ? "PAYE" : "PARTIELLEMENT_PAYE";
      const fullyConsumesTx = toCents(allocAmount) === toCents(txRemaining);

      const payment = await tx.payment.create({
        data: {
          invoiceId,
          amount: allocAmount,
          paidAt: transaction.transactionDate,
          method: "virement",
          reference: transaction.reference ?? undefined,
          notes: RECONCILIATION_PAYMENT_NOTE,
          isReconciled: true,
        },
      });
      await tx.invoice.update({ where: { id: invoiceId }, data: { status } });
      // Facture en gestion de tiers soldée par le net : part gardée par l'agence.
      if (status === "PAYE" && fresh.isThirdPartyManaged) await settleAgencyShare(tx, societyId, invoiceId, transaction.transactionDate);
      await tx.bankReconciliation.create({
        data: {
          transactionId,
          paymentId: payment.id,
          amount: allocAmount,
          isValidated: true,
          validatedAt: new Date(),
          validatedBy: context.userId,
        },
      });
      // Journal BQUE : créé uniquement quand la tx est totalement ventilée
      // (sinon on aurait une écriture partielle puis une autre — pas propre).
      if (fullyConsumesTx) {
        // Ordre inverse : une reprise a pu précéder cette facture.
        if (locked.journalEntryId && consumed > 0 && await tx.tenantBalanceAdjustment.findFirst({
          where: { societyId, reconciledBankTransactionId: transactionId, isReconciled: true },
          select: { id: true },
        })) {
          const year = await requireOpenFiscalYearIdForDate(tx, societyId, transaction.transactionDate);
          await assertTenantReceiptDraft(tx, societyId, transaction, locked.journalEntryId, year);
        }
        const journalEntryId = locked.journalEntryId ?? await createBankJournalEntryForTransaction(
          tx,
          societyId,
          {
            ...transaction,
            reconciliations: [{ amount: allocAmount, payment: { invoice } }],
          },
          { linkTransaction: false }
        );
        await tx.bankTransaction.update({
          where: { id: transactionId },
          data: { isReconciled: true, journalEntryId },
        });
      }
      return { newStatus: status, paymentId: payment.id, previousStatus: fresh.status };
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "BankReconciliation",
      entityId: transactionId,
      details: { invoiceId, action: "reconcile_invoice", journalType: "BQUE" },
    });

    // Webhooks (API publique) : après la transaction réussie, statut précédent relu sous verrou.
    await emitPaymentOutcome(societyId, {
      paymentIds: [paymentId],
      paidInvoiceIds: becamePaid(previousStatus, newStatus) ? [invoiceId] : [],
    });

    revalidatePath("/banque");
    revalidatePath(`/banque/${transaction.bankAccountId}/rapprochement`);
    revalidatePath("/comptabilite");
    revalidatePath("/facturation");
    revalidatePath("/locataires");
    revalidateSocietyAnalytics(societyId);
    if (invoice.tenantId) {
      revalidatePath(`/locataires/${invoice.tenantId}`);
    }

    if (newStatus === "PAYE" && invoice.invoiceType === "APPEL_LOYER") {
      runAfterResponse("reconcileWithInvoice.quittance", () =>
        generateAndSendQuittance(societyId, invoiceId, transaction.transactionDate, context.userId)
      );
    }

    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    if (error instanceof NoOpenFiscalYearError) return { success: false, error: error.message };
    if (error instanceof ClosedFiscalYearError) return { success: false, error: error.message };
    if (error instanceof PaymentConflictError) return { success: false, error: error.message };
    if (error instanceof JournalBalanceError) return { success: false, error: error.message };
    console.error("[reconcileWithInvoice]", error);
    return { success: false, error: "Erreur lors du rapprochement" };
  }
}

// ─── Rapprochement avec une échéance de prêt ─────────────────────────────────

export async function reconcileWithLoanLine(
  societyId: string,
  transactionId: string,
  loanLineId: string,
  fee?: LoanFee
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "banque", permission: "write" });

    const [transaction, loanLine] = await Promise.all([
      prisma.bankTransaction.findFirst({
        where: { id: transactionId, bankAccount: { societyId }, isReconciled: false },
        include: { bankAccount: { select: { id: true, bankName: true, accountName: true } } },
      }),
      prisma.loanAmortizationLine.findFirst({
        where: { id: loanLineId, isPaid: false, loan: { societyId } },
      }),
    ]);
    if (!transaction) return { success: false, error: "Transaction introuvable ou déjà rapprochée" };
    if (!loanLine) return { success: false, error: "Échéance introuvable" };
    if (transaction.amount >= 0) {
      return { success: false, error: "Une échéance de prêt doit être rapprochée avec une transaction bancaire débitrice" };
    }
    const transactionAmount = Math.abs(transaction.amount);
    const resolved = resolveLoanComponentMatch(loanLine, transactionAmount);
    if (resolved === "ambiguous") return { success: false, error: AMBIGUOUS_LOAN_MESSAGE };
    let match: LoanComponentMatch | null;
    if (resolved === "chooseFee") {
      if (fee !== "interest" && fee !== "insurance") return { success: false, error: LOAN_FEE_PROMPT };
      match = { components: [fee], isFullInstallment: false };
    } else {
      // Un choix ancien ne doit jamais être reporté sur la part restante.
      if (fee !== undefined) return { success: false, error: "Choix indisponible. Actualisez le débit et l’échéance." };
      match = resolved;
    }
    if (!match) {
      return {
        success: false,
        error: "Le montant de la transaction ne correspond ni au total ni à un composant non rapproché de l'échéance (capital, intérêts, assurance)",
      };
    }

    await prisma.$transaction(async (tx) => {
      const bank = buildBankAccountFallback(transaction.bankAccount ?? { id: transaction.bankAccountId });
      if (transaction.journalEntryId) {
        const locked = await lockBankTransaction(tx, transactionId);
        if (locked.isReconciled || locked.journalEntryId !== transaction.journalEntryId) {
          throw new PaymentConflictError("Le débit a changé. Actualisez le rapprochement.");
        }
      }
      const [compte512, compte164, compte661, compte616] = await Promise.all([
        tx.accountingAccount.upsert({
          where: { societyId_code: { societyId, code: bank.code } },
          update: {},
          create: { societyId, ...bank },
        }),
        tx.accountingAccount.upsert({
          where: { societyId_code: { societyId, code: "164000" } },
          update: {},
          create: { societyId, code: "164000", label: "Emprunts aupres des etablissements de credit", type: "1" },
        }),
        tx.accountingAccount.upsert({
          where: { societyId_code: { societyId, code: "661100" } },
          update: {},
          create: { societyId, code: "661100", label: "Interets des emprunts", type: "6" },
        }),
        tx.accountingAccount.upsert({
          where: { societyId_code: { societyId, code: "616000" } },
          update: {},
          create: { societyId, code: "616000", label: "Primes d'assurance", type: "6" },
        }),
      ]);

      const journalLines = [
        ...(match.components.includes("principal")
          ? [
              {
                accountId: compte164.id,
                debit: roundCents(loanLine.principalPayment),
                credit: 0,
                label: "Remboursement capital emprunt",
              },
            ]
          : []),
        ...(match.components.includes("interest")
          ? [
              {
                accountId: compte661.id,
                debit: roundCents(loanLine.interestPayment),
                credit: 0,
                label: "Intérêts d'emprunt",
              },
            ]
          : []),
        ...(match.components.includes("insurance")
          ? [
              {
                accountId: compte616.id,
                debit: roundCents(loanLine.insurancePayment),
                credit: 0,
                label: "Assurance emprunteur",
              },
            ]
          : []),
        {
          accountId: compte512.id,
          debit: 0,
          credit: roundCents(transactionAmount),
          label: transaction.label,
        },
      ];

      // Variante stricte : throw NoOpenFiscalYearError si aucun exercice
      // n'est ouvert à la date de la transaction. Catché au niveau de l'action.
      const loanJournalFiscalYearId = await requireOpenFiscalYearIdForDate(
        tx, societyId, transaction.transactionDate
      );
      if (transaction.journalEntryId) {
        await assertLinkedBankDraft(
          tx, societyId, transaction, transaction.journalEntryId, loanJournalFiscalYearId, journalLines
        );
      }
      const journalEntry = transaction.journalEntryId
        ? null
        : await tx.journalEntry.create({
            data: {
              societyId,
              fiscalYearId: loanJournalFiscalYearId,
              journalType: "BQUE",
              entryDate: transaction.transactionDate,
              label: transaction.label,
              reference: transaction.reference ?? undefined,
              lines: {
                create: balancedLines(journalLines),
              },
            },
          });

      const isPaid = isLoanLineFullyPaidAfterMatch(loanLine, match);
      const updateData: {
        principalPaidAt?: Date;
        interestPaidAt?: Date;
        insurancePaidAt?: Date;
        principalBankTransactionId?: string;
        interestBankTransactionId?: string;
        insuranceBankTransactionId?: string;
        isPaid: boolean;
        paidAt: Date | null;
      } = {
        isPaid,
        paidAt: isPaid ? transaction.transactionDate : null,
      };
      if (match.components.includes("principal")) {
        updateData.principalPaidAt = transaction.transactionDate;
        updateData.principalBankTransactionId = transactionId;
      }
      if (match.components.includes("interest")) {
        updateData.interestPaidAt = transaction.transactionDate;
        updateData.interestBankTransactionId = transactionId;
      }
      if (match.components.includes("insurance")) {
        updateData.insurancePaidAt = transaction.transactionDate;
        updateData.insuranceBankTransactionId = transactionId;
      }

      await tx.bankTransaction.update({
        where: { id: transactionId, isReconciled: false, AND: { journalEntryId: transaction.journalEntryId } },
        data: {
          isReconciled: true,
          ...(journalEntry ? { journalEntryId: journalEntry.id } : {}),
        },
      });
      await tx.loanAmortizationLine.update({
        // Une autre opération peut avoir pointé une composante depuis la lecture.
        where: {
          id: loanLineId, isPaid: false,
          principalPayment: loanLine.principalPayment,
          interestPayment: loanLine.interestPayment,
          insurancePayment: loanLine.insurancePayment,
          totalPayment: loanLine.totalPayment,
          principalPaidAt: loanLine.principalPaidAt,
          interestPaidAt: loanLine.interestPaidAt,
          insurancePaidAt: loanLine.insurancePaidAt,
        },
        data: updateData,
      });
    }).catch((error: unknown) => {
      // Ne signaler un conflit que si la transaction a été annulée.
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        const model = error.meta?.modelName;
        const changed = error.code === "P2025" && (model === "BankTransaction" || model === "LoanAmortizationLine");
        const accountCreated = error.code === "P2002" && model === "AccountingAccount";
        if (changed || accountCreated) {
          throw new PaymentConflictError(
            "Une autre opération a modifié les données de ce rapprochement. Actualisez la page et vérifiez le débit et l’échéance avant de réessayer."
          );
        }
      }
      throw error;
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "LoanAmortizationLine",
      entityId: loanLineId,
      details: {
        transactionId,
        action: "reconcile_loan_payment",
        journalType: "BQUE",
        components: match.components,
        ...(fee ? { selectedFee: fee } : {}),
        isFullInstallment: match.isFullInstallment,
      },
    });

    revalidatePath("/banque");
    revalidatePath(`/banque/${transaction.bankAccountId}/rapprochement`);
    revalidatePath("/comptabilite");
    revalidatePath("/emprunts");
    revalidateSocietyAnalytics(societyId);
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    if (error instanceof NoOpenFiscalYearError) return { success: false, error: error.message };
    if (error instanceof ClosedFiscalYearError) return { success: false, error: error.message };
    if (error instanceof PaymentConflictError) return { success: false, error: error.message };
    if (error instanceof JournalBalanceError) return { success: false, error: error.message };
    console.error("[reconcileWithLoanLine]", error);
    return { success: false, error: "Erreur lors du rapprochement" };
  }
}

// ─── Ventilation d'un virement sur plusieurs factures ─────────────────────────

export interface AllocationInput {
  invoiceId: string;
  amount: number;
}

/**
 * Ventile un virement bancaire sur plusieurs factures du même locataire.
 *
 * Couvre :
 *   - 1 virement → 1 facture (somme = montant)
 *   - 1 virement → N factures (somme = montant)
 *   - Trop-perçu (somme < montant transaction) → avoir créé via
 *     `TenantBalanceAdjustment` négatif sur le locataire commun
 *   - Paiement partiel (somme < montant transaction sans excédent à crédit)
 *     → la transaction reste partiellement rapprochée
 *
 * Règles :
 *   - Toutes les factures doivent appartenir à la même société et au même
 *     locataire (pour pouvoir attribuer l'éventuel excédent).
 *   - La somme allouée ne peut pas dépasser le montant du virement.
 *   - Une seule allocation par invoiceId (pas de double imputation).
 */
export async function reconcileTransactionWithAllocations(
  societyId: string,
  transactionId: string,
  allocations: AllocationInput[],
  options?: { creditExcessToTenant?: boolean; expectedRemainingCents?: number }
): Promise<ActionResult<{ paymentIds: string[]; balanceAdjustmentId: string | null }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "banque", permission: "write" });

    if (!allocations.length) {
      return { success: false, error: "Aucune facture sélectionnée pour la ventilation" };
    }
    const dedupSet = new Set(allocations.map((a) => a.invoiceId));
    if (dedupSet.size !== allocations.length) {
      return { success: false, error: "Une même facture ne peut pas apparaître plusieurs fois dans la ventilation" };
    }
    for (const a of allocations) {
      if (!Number.isFinite(a.amount) || a.amount <= 0 || toCents(a.amount) / 100 !== a.amount) {
        return { success: false, error: "Tous les montants alloués doivent être strictement positifs" };
      }
    }

    const transaction = await prisma.bankTransaction.findFirst({
      where: { id: transactionId, bankAccount: { societyId } },
      include: {
        reconciliations: { select: { amount: true } },
        bankAccount: { select: { id: true, bankName: true, accountName: true } },
      },
    });
    if (!transaction) return { success: false, error: "Transaction introuvable" };
    if (transaction.amount <= 0) {
      return { success: false, error: "Une ventilation locataire nécessite une transaction créditrice (encaissement)" };
    }

    const alreadyAllocated = transaction.reconciliations.reduce((s, r) => s + r.amount, 0);
    const totalAllocated = allocations.reduce((s, a) => s + a.amount, 0);
    if (toCents(alreadyAllocated) + toCents(totalAllocated) > toCents(transaction.amount)) {
      return {
        success: false,
        error: `Ventilation totale (${(alreadyAllocated + totalAllocated).toFixed(2)} €) dépasse le montant du virement (${transaction.amount.toFixed(2)} €)`,
      };
    }

    const invoices = await prisma.invoice.findMany({
      where: { id: { in: allocations.map((a) => a.invoiceId) }, societyId },
      select: {
        id: true,
        tenantId: true,
        leaseId: true,
        totalTTC: true,
        invoiceType: true,
        isThirdPartyManaged: true,
        expectedNetAmount: true,
        status: true,
        payments: INVOICE_REMAINING_DUE_SELECT.payments,
        creditNotes: INVOICE_REMAINING_DUE_SELECT.creditNotes,
      },
    });
    if (invoices.length !== allocations.length) {
      return { success: false, error: "Une ou plusieurs factures sont introuvables pour cette société" };
    }
    for (const invoice of invoices) {
      const invoiceError = nonReconcilableInvoiceError(invoice);
      if (invoiceError) return { success: false, error: invoiceError };
    }

    const amounts = new Map(allocations.map((a) => [a.invoiceId, a.amount]));
    for (const invoice of invoices) {
      const remaining = invoiceRemainingDue(invoice);
      if (amounts.get(invoice.id)! > remaining) {
        return { success: false, error: "La ventilation dépasse le reste dû (" + remaining.toFixed(2) + " €). Affectez le surplus au crédit du locataire." };
      }
    }

    const uniqueTenants = new Set(invoices.map((i) => i.tenantId));
    if (uniqueTenants.size !== 1) {
      return { success: false, error: "Les factures ventilées doivent appartenir au même locataire" };
    }
    const tenantId = invoices[0].tenantId;

    const creditExcess = options?.creditExcessToTenant !== false; // défaut: true

    // Collecte les factures APPEL_LOYER qui basculent à PAYE pour déclencher
    // la génération de quittance (en dehors de la transaction pour éviter
    // d'allonger le lock et permettre la génération async via @react-pdf).
    const invoicesNewlyPaid: string[] = [];
    // Toutes les factures soldées par la ventilation (webhook invoice.paid), statut relu sous verrou.
    const invoicesSettled: string[] = [];

    const created = await prisma.$transaction(async (tx) => {
      // Verrou de la transaction puis des factures ; reste disponible et restes
      // dus relus sous verrou (anomalies A03/A05, 17/12/2026) : deux
      // ventilations simultanées de 600 € sur un virement de 1 000 € ne peuvent
      // plus passer toutes les deux.
      const locked = await lockBankTransaction(tx, transactionId);
      await lockInvoices(tx, allocations.map((a) => a.invoiceId));
      const consumed = await bankTransactionConsumed(tx, transactionId);
      const available = round2(locked.amount - consumed);
      if (options?.expectedRemainingCents !== undefined &&
          (toCents(available) !== options.expectedRemainingCents || transaction.isReconciled !== locked.isReconciled)) {
        throw new PaymentConflictError("Le reste disponible a changé. Fermez puis rouvrez la ventilation pour vérifier le nouveau montant.");
      }
      if (locked.isReconciled) {
        const share = (await loadBankTransactionShares([locked], societyId, tx)).get(transactionId);
        const residual = tenantResidual(share);
        if (!residual || residual.tenantId !== tenantId || toCents(available) !== toCents(residual.amount)
            || toCents(totalAllocated) > toCents(available) || allocations.some(a => toCents(a.amount) / 100 !== a.amount)
            || invoices.some(i => i.isThirdPartyManaged)) {
          throw new PaymentConflictError("Crédit indisponible ou incompatible avec ce locataire. Rechargez la page.");
        }
      }
      if (toCents(totalAllocated) > toCents(available)) {
        throw new PaymentConflictError(
          `Ventilation (${round2(totalAllocated).toFixed(2)} €) supérieure au reste disponible du virement (${Math.max(0, available).toFixed(2)} €) : il a été affecté entre-temps. Rechargez la page.`,
        );
      }
      const freshInvoices = await tx.invoice.findMany({
        where: { id: { in: allocations.map((a) => a.invoiceId) }, societyId },
        select: {
          id: true,
          invoiceType: true,
          status: true,
          tenantId: true,
          ...INVOICE_REMAINING_DUE_SELECT,
        },
      });
      for (const allocation of allocations) {
        const fresh = (freshInvoices ?? []).find((i) => i.id === allocation.invoiceId);
        if (!fresh) throw new PaymentConflictError("Une ou plusieurs factures sont introuvables pour cette société");
        if (fresh.tenantId !== tenantId || (locked.isReconciled && fresh.isThirdPartyManaged))
          throw new PaymentConflictError("La facture a changé de locataire ou de mode de gestion.");
        const freshError = nonReconcilableInvoiceError(fresh);
        if (freshError) throw new PaymentConflictError(freshError);
        const remaining = invoiceRemainingDue(fresh);
        if (allocation.amount > remaining + 0.005) {
          throw new PaymentConflictError(
            "La ventilation dépasse le reste dû (" + remaining.toFixed(2) + " €). Affectez le surplus au crédit du locataire.",
          );
        }
      }
      const excessUnderLock = round2(locked.amount - consumed - totalAllocated);
      if (!locked.isReconciled && consumed > 0 && excessUnderLock > 0 && creditExcess) {
        const prior = (await loadBankTransactionShares([locked], societyId, tx)).get(transactionId);
        if (!prior || prior.hasIgnored || prior.byTenant.size !== 1 || !prior.byTenant.has(tenantId)) {
          throw new PaymentConflictError("Virement partagé. Laissez le surplus à ventiler puis désignez son bénéficiaire.");
        }
      }
      const fullyReconcile = excessUnderLock === 0 || (excessUnderLock > 0 && creditExcess);

      const paymentIds: string[] = [];

      for (const allocation of allocations) {
        const invoice = invoices.find((i) => i.id === allocation.invoiceId)!;
        const payment = await tx.payment.create({
          data: {
            invoiceId: allocation.invoiceId,
            amount: allocation.amount,
            paidAt: transaction.transactionDate,
            method: "virement",
            reference: transaction.reference ?? undefined,
            notes: RECONCILIATION_PAYMENT_NOTE,
            isReconciled: true,
          },
        });
        paymentIds.push(payment.id);

        await tx.bankReconciliation.create({
          data: {
            transactionId,
            paymentId: payment.id,
            amount: allocation.amount,
            isValidated: true,
            validatedAt: new Date(),
            validatedBy: context.userId,
          },
        });

        const paidAgg = await tx.payment.aggregate({
          where: { invoiceId: allocation.invoiceId },
          _sum: { amount: true },
        });
        const paidSoFar = paidAgg._sum.amount ?? 0;
        const target = (invoice.isThirdPartyManaged && invoice.expectedNetAmount
          ? invoice.expectedNetAmount
          : invoice.totalTTC) - invoiceCreditedAmount(invoice);
        const newStatus = toCents(paidSoFar) >= toCents(target) ? "PAYE" : "PARTIELLEMENT_PAYE";
        await tx.invoice.update({
          where: { id: allocation.invoiceId },
          data: { status: newStatus },
        });
        // Facture en gestion de tiers soldée par le net : part gardée par l'agence.
        if (newStatus === "PAYE" && invoice.isThirdPartyManaged) {
          await settleAgencyShare(tx, societyId, allocation.invoiceId, transaction.transactionDate);
        }
        const freshStatus = (freshInvoices ?? []).find((i) => i.id === allocation.invoiceId)?.status;
        if (becamePaid(freshStatus, newStatus) && !invoicesSettled.includes(allocation.invoiceId)) {
          invoicesSettled.push(allocation.invoiceId);
        }

        if (
          newStatus === "PAYE" &&
          invoice.invoiceType === "APPEL_LOYER" &&
          invoice.status !== "PAYE"
        ) {
          invoicesNewlyPaid.push(allocation.invoiceId);
        }
      }

      // Pas d'écriture « Avoir — trop-perçu » créée en base : le surplus d'un
      // virement dont ce locataire est le seul bénéficiaire lui revient
      // implicitement (src/lib/tenant-bank-share.ts). Créer en plus une
      // TenantBalanceAdjustment de -excess doublerait le crédit.
      // Clôture = écriture BQUE dans la même opération (anomalie A07,
      // 17/12/2026) : une transaction intégralement ventilée n'est jamais
      // marquée rapprochée sans son écriture. Si l'écriture échoue (exercice
      // clôturé…), toute la ventilation est annulée.
      if (fullyReconcile) {
        const journalEntryId = locked.journalEntryId ?? await createBankJournalEntryForTransaction(
          tx,
          societyId,
          {
            ...transaction,
            reconciliations: invoices.map((invoice) => ({ payment: { invoice } })),
          },
          { linkTransaction: false },
        );
        await tx.bankTransaction.update({
          where: { id: transactionId },
          data: { isReconciled: true, journalEntryId },
        });
      }

      return { paymentIds, balanceAdjustmentId: null as string | null, excess: creditExcess ? excessUnderLock : 0 };
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "BankReconciliation",
      entityId: transactionId,
      details: {
        action: "reconcile_transaction_allocations",
        transactionId,
        allocations: allocations.length,
        totalAllocated: round2(totalAllocated),
        excess: created.excess,
        tenantId,
        invoiceIds: allocations.map((a) => a.invoiceId),
      },
    });

    // Webhooks (API publique) : après la transaction réussie.
    await emitPaymentOutcome(societyId, { paymentIds: created.paymentIds, paidInvoiceIds: invoicesSettled });

    // Quittances auto pour les loyers fraîchement soldés. Non bloquant : si
    // la génération échoue (Storage indispo, etc.) on log et on continue.
    // Même protection que reconcileWithInvoice : la fonction interne vérifie
    // l'existence d'une quittance pour la période avant d'en créer une.
    for (const invoiceId of invoicesNewlyPaid) {
      runAfterResponse("reconcileTransactionWithAllocations.quittance", () =>
        generateAndSendQuittance(societyId, invoiceId, transaction.transactionDate, context.userId)
      );
    }

    revalidatePath("/banque");
    revalidatePath(`/banque/${transaction.bankAccountId}/rapprochement`);
    revalidatePath(`/banque/${transaction.bankAccountId}`);
    revalidatePath("/comptabilite");
    revalidatePath("/facturation");
    revalidatePath(`/locataires/${tenantId}`);
    revalidateSocietyAnalytics(societyId);

    return { success: true, data: { paymentIds: created.paymentIds, balanceAdjustmentId: created.balanceAdjustmentId } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    if (error instanceof NoOpenFiscalYearError) return { success: false, error: error.message };
    if (error instanceof ClosedFiscalYearError) return { success: false, error: error.message };
    if (error instanceof PaymentConflictError) return { success: false, error: error.message };
    if (error instanceof JournalBalanceError) return { success: false, error: error.message };
    console.error("[reconcileTransactionWithAllocations]", error);
    return { success: false, error: "Erreur lors de la ventilation du virement" };
  }
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Clôture une BankTransaction partiellement rapprochée en créditant le reste
 * (surplus / trop-perçu) au compte d'un locataire sous forme de reprise de
 * solde créditrice (TenantBalanceAdjustment avec amount négatif).
 *
 * Déclenche aussi la mise à jour isReconciled=true + lie la reprise à la
 * transaction via reconciledBankTransactionId. Si tenantId n'est pas fourni,
 * tente de l'inférer des rapprochements existants (OK si un seul locataire).
 */
export async function closeTransactionWithSurplusCredit(
  societyId: string,
  transactionId: string,
  tenantIdOverride?: string,
  expectedRemainingCents?: number,
): Promise<ActionResult<{ creditedAmount: number; tenantId: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "banque", permission: "write" });

    const transaction = await prisma.bankTransaction.findFirst({
      where: { id: transactionId, bankAccount: { societyId } },
      include: {
        bankAccount: { select: { id: true, bankName: true, accountName: true } },
        reconciliations: {
          select: {
            amount: true,
            payment: {
              select: {
                invoice: {
                  select: { id: true, tenantId: true, leaseId: true, isThirdPartyManaged: true, managementFeeTTC: true },
                },
              },
            },
          },
        },
      },
    });
    if (!transaction) return { success: false, error: "Transaction introuvable" };
    if (transaction.isReconciled) {
      return { success: false, error: "Cette transaction est déjà entièrement rapprochée" };
    }
    if (transaction.amount <= 0) {
      return { success: false, error: "Un crédit locataire nécessite une transaction entrante" };
    }

    // Bénéficiaires déjà présents sur la transaction (factures rapprochées).
    const tenantIds = new Set<string>();
    const leaseIds = new Set<string>();
    for (const r of transaction.reconciliations) {
      if (r.payment?.invoice?.tenantId) tenantIds.add(r.payment.invoice.tenantId);
      if (r.payment?.invoice?.leaseId) leaseIds.add(r.payment.invoice.leaseId);
    }

    // Déterminer le locataire bénéficiaire
    const tenantId = tenantIdOverride ?? (tenantIds.size === 1 ? Array.from(tenantIds)[0] : null);
    if (!tenantId) {
      return {
        success: false,
        error: tenantIds.size === 0
          ? "Impossible de déterminer le locataire — aucune facture rapprochée. Précisez le locataire explicitement."
          : "Plusieurs locataires sont rapprochés sur cette transaction. Précisez explicitement à qui créditer le surplus.",
      };
    }

    // Vérifier que le locataire appartient bien à la société
    const tenant = await prisma.tenant.findFirst({
      where: { id: tenantId, societyId },
      select: { id: true },
    });
    if (!tenant) return { success: false, error: "Locataire introuvable" };

    const remaining = await prisma.$transaction(async (tx) => {
      const locked = await lockBankTransaction(tx, transactionId);
      if (locked.isReconciled) throw new PaymentConflictError("Cette transaction est déjà entièrement rapprochée");
      // Reste relu sous verrou : rapprochements ET reprises déjà soldées (A05).
      const consumed = await bankTransactionConsumed(tx, transactionId);
      const rest = round2(locked.amount - consumed);
      if (rest <= 0.005) throw new PaymentConflictError("Aucun reste à créditer sur cette transaction");

      // Anomalie A08 (17/12/2026) : le surplus d'un virement ne revient
      // implicitement qu'à son SEUL bénéficiaire (src/lib/tenant-bank-share.ts).
      // Si le locataire désigné n'est pas ce bénéficiaire unique (autre
      // locataire, plusieurs locataires, aucune facture rapprochée), le crédit
      // est inscrit explicitement dans son compte : reprise créditrice
      // rattachée au virement (source BANK_RECONCILIATION, supprimée si le
      // rapprochement est annulé).
      const share = (await loadBankTransactionShares([locked], societyId, tx)).get(transactionId);
      const beneficiaries = new Set(share?.byTenant.keys());
      if (expectedRemainingCents !== undefined &&
          (toCents(rest) !== expectedRemainingCents || share?.hasIgnored || !beneficiaries.has(tenantId))) {
        throw new PaymentConflictError("Le reste ou son bénéficiaire a changé. Actualisez le rapprochement.");
      }
      const implicit = !share?.hasIgnored && beneficiaries.size === 1 && beneficiaries.has(tenantId);
      if (!implicit) {
        await tx.tenantBalanceAdjustment.create({
          data: {
            societyId,
            tenantId,
            leaseId: tenantIds.size === 1 && tenantIds.has(tenantId) && leaseIds.size === 1 ? Array.from(leaseIds)[0] : null,
            label: `Trop-perçu sur virement du ${transaction.transactionDate.toLocaleDateString("fr-FR", { timeZone: "Europe/Paris" })}`,
            amount: -rest,
            dueDate: transaction.transactionDate,
            reference: transaction.reference ?? null,
            source: "BANK_RECONCILIATION",
            isReconciled: true,
            reconciledAt: new Date(),
            reconciledBankTransactionId: transactionId,
          },
        });
      }

      // Clôture = écriture BQUE dans la même opération (anomalie A07) : si
      // l'écriture échoue (exercice clôturé…), la clôture échoue aussi.
      const journalEntryId = locked.journalEntryId ?? await createBankJournalEntryForTransaction(
        tx,
        societyId,
        {
          ...transaction,
          reconciliations: transaction.reconciliations.length
            ? transaction.reconciliations.map((r) => ({ payment: { invoice: r.payment?.invoice ?? null } }))
            // Encaissement locataire sans facture : contrepartie 411 (pas le compte de catégorie).
            : [{ payment: { invoice: null } }],
        },
        { linkTransaction: false },
      );
      await tx.bankTransaction.update({
        where: { id: transactionId },
        data: { isReconciled: true, journalEntryId },
      });
      return rest;
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "BankTransaction",
      entityId: transactionId,
      details: {
        action: "close_tx_with_surplus_credit",
        transactionId,
        tenantId,
        creditedAmount: remaining,
      },
    });

    revalidatePath("/banque");
    revalidatePath(`/banque/${transaction.bankAccountId}`);
    revalidatePath(`/banque/${transaction.bankAccountId}/rapprochement`);
    revalidatePath("/comptabilite");
    revalidatePath("/facturation");
    revalidatePath(`/locataires/${tenantId}`);
    revalidateSocietyAnalytics(societyId);

    return { success: true, data: { creditedAmount: remaining, tenantId } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    if (error instanceof NoOpenFiscalYearError) return { success: false, error: error.message };
    if (error instanceof ClosedFiscalYearError) return { success: false, error: error.message };
    if (error instanceof PaymentConflictError) return { success: false, error: error.message };
    if (error instanceof JournalBalanceError) return { success: false, error: error.message };
    console.error("[closeTransactionWithSurplusCredit]", error);
    return { success: false, error: "Erreur lors de la clôture du virement" };
  }
}
