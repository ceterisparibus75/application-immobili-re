"use server";
import { loadOpenBankAmounts } from "@/lib/bank-open-amount";
import { loadBankTransactionShares } from "@/lib/tenant-bank-share";
import { toCents } from "@/lib/money-cents";
import { tenantResidual } from "@/lib/tenant-residual";


import { BANK_PAYMENT_WHERE } from "@/lib/agency-payment";
import { prisma } from "@/lib/prisma";
import { getOptionalSocietyActionContext } from "@/lib/action-society";
import { INVOICE_REMAINING_DUE_SELECT, invoiceRemainingDue, UNPAID_EPSILON, unpaidInvoiceWhere } from "@/lib/invoice-unpaid";
import { invoiceCreditedAmount, invoicePaidAmount } from "@/lib/invoice-outstanding";
import {
  agencyCollectedInvoiceIds,
  computeSuggestionScore,
  findLoanComponentMatch,
  tenantDisplayName,
  type BankReconciliationSuggestion,
  type ReconciliationCandidate,
  type ReconciliationCandidateKind,
} from "@/actions/bank-reconciliation-shared";
import {
  suggestAllocations,
  type SuggestedAllocation,
} from "@/lib/invoice-allocation-suggest";

// ─── Données pour le rapprochement ────────────────────────────────────────────

export async function getUnreconciledTransactions(
  societyId: string,
  bankAccountId: string,
  transactionId?: string,
) {
  if (!(await getOptionalSocietyActionContext(societyId, { module: "banque", permission: "read" }))) return [];

  const rows = await prisma.bankTransaction.findMany({
    where: {
      bankAccountId,
      ...(transactionId && { id: transactionId }),
      isReconciled: false,
      bankAccount: { societyId },
    },
    select: {
      id: true,
      transactionDate: true,
      amount: true,
      label: true,
      reference: true,
      journalEntryId: true,
      reconciliations: {
        select: {
          amount: true,
          payment: {
            select: {
              invoice: {
                select: {
                  tenantId: true,
                  invoiceNumber: true,
                  tenant: { select: { companyName: true, firstName: true, lastName: true, entityType: true } },
                },
              },
            },
          },
        },
      },
    },
    orderBy: { transactionDate: "desc" },
  });

  const amounts = await loadOpenBankAmounts(societyId, rows);
  const partialIds = rows.filter(row => row.amount > 0 && amounts(row).allocated > 0).map(row => row.id);
  const adjustments = partialIds.length ? await prisma.tenantBalanceAdjustment.findMany({
    where: { societyId, isReconciled: true, reconciledBankTransactionId: { in: partialIds } },
    select: { reconciledBankTransactionId: true, tenantId: true,
      tenant: { select: { companyName: true, firstName: true, lastName: true, entityType: true } } },
  }) : [];
  return rows.map((tx) => {
    const { allocated, remaining } = amounts(tx);
    const tenantIds = new Set<string>();
    const tenants: Array<{ id: string; name: string }> = [];
    for (const r of tx.reconciliations) {
      const t = r.payment?.invoice?.tenant;
      const tid = r.payment?.invoice?.tenantId;
      if (!tid || tenantIds.has(tid)) continue;
      tenantIds.add(tid);
      const name =
        t?.entityType === "PERSONNE_MORALE"
          ? (t.companyName ?? "—")
          : `${t?.firstName ?? ""} ${t?.lastName ?? ""}`.trim() || "—";
      tenants.push({ id: tid, name });
    }
    for (const adj of adjustments) {
      if (adj.reconciledBankTransactionId !== tx.id || tenantIds.has(adj.tenantId)) continue;
      tenantIds.add(adj.tenantId);
      tenants.push({ id: adj.tenantId, name: tenantDisplayName(adj.tenant) });
    }
    return {
      id: tx.id,
      transactionDate: tx.transactionDate,
      amount: tx.amount,
      label: tx.label,
      reference: tx.reference,
      journalEntryId: tx.journalEntryId,
      alreadyAllocated: allocated / 100,
      remainingAmount: remaining / 100,
      isPartiallyAllocated: allocated > 0,
      allocatedTenants: tenants,
    };
  });
}

export async function getUnreconciledPayments(societyId: string) {
  if (!(await getOptionalSocietyActionContext(societyId, { module: "banque", permission: "read" }))) return [];

  const payments = await prisma.payment.findMany({
    where: {
      isReconciled: false,
      // Part retenue par une agence : aucune somme reçue en banque (agency-payment.ts).
      ...BANK_PAYMENT_WHERE,
      invoice: { societyId },
    },
    select: {
      id: true,
      amount: true,
      paidAt: true,
      method: true,
      reference: true,
      invoice: {
        select: {
          id: true, isThirdPartyManaged: true,
          tenant: { select: { companyName: true, firstName: true, lastName: true } },
        },
      },
    },
    orderBy: { paidAt: "desc" },
  });
  const reports = await agencyCollectedInvoiceIds(prisma, societyId, payments.map(payment => ({ payment })));
  return payments.map(p => ({ ...p, allowsRounding: reports.has(p.invoice?.id) }));
}

export async function getReconciledItems(societyId: string, bankAccountId: string) {
  if (!(await getOptionalSocietyActionContext(societyId, { module: "banque", permission: "read" }))) return [];

  const rows = await prisma.bankReconciliation.findMany({
    where: {
      transaction: {
        bankAccountId,
        bankAccount: { societyId },
      },
    },
    select: {
      id: true,
      transaction: {
        select: {
          id: true,
          isReconciled: true,
          label: true,
          transactionDate: true,
          amount: true,
          journalEntryId: true,
        },
      },
      payment: {
        select: {
          invoice: {
            select: {
              tenant: { select: { companyName: true, firstName: true, lastName: true } },
            },
          },
        },
      },
    },
    orderBy: { createdAt: "desc" },
  });
  const candidates = new Map(rows.filter(r => r.transaction.isReconciled && r.transaction.amount > 0)
    .map(r => [r.transaction.id, r.transaction]));
  const shares = await loadBankTransactionShares([...candidates.values()], societyId);
  return rows.map(row => {
    const id = row.transaction.id;
    const residual = candidates.delete(id) ? tenantResidual(shares.get(id)) : null;
    return { ...row, residual: residual?.amount ?? 0 };
  });
}

// ─── Factures en attente (loyers appelés) ─────────────────────────────────────

export async function getPendingInvoices(societyId: string) {
  if (!(await getOptionalSocietyActionContext(societyId, { module: "banque", permission: "read" }))) return [];

  const invoices = await prisma.invoice.findMany({
    // Règle unique des impayés (src/lib/invoice-unpaid.ts) : reste dû net des paiements,
    // du net attendu en gestion de tiers et des avoirs émis rattachés.
    where: unpaidInvoiceWhere({ societyId, deposits: "include" }),
    select: {
      ...INVOICE_REMAINING_DUE_SELECT,
      id: true,
      invoiceNumber: true,
      invoiceType: true,
      dueDate: true,
      status: true,
      tenant: { select: { companyName: true, firstName: true, lastName: true } },
    },
    orderBy: { dueDate: "asc" },
  });

  return invoices
    .map(({ creditNotes: _creditNotes, ...invoice }) => ({
      ...invoice,
      totalTTC: invoiceRemainingDue({ ...invoice, creditNotes: _creditNotes }),
    }))
    .filter((invoice) => invoice.totalTTC > 0.01);
}

// ─── Échéances de prêts à rapprocher ─────────────────────────────────────────

export async function getUpcomingLoanLines(societyId: string) {
  if (!(await getOptionalSocietyActionContext(societyId, { module: "banque", permission: "read" }))) return [];

  return prisma.loanAmortizationLine.findMany({
    where: {
      isPaid: false,
      dueDate: { lte: new Date() },
      loan: { societyId, status: "EN_COURS" },
      // Exclut les lignes techniques (cap + int + ass = 0) — typiquement issues
      // d'un import PDF où une colonne du tableau n'a pas été extraite.
      OR: [
        { principalPayment: { gt: 0.01 } },
        { interestPayment: { gt: 0.01 } },
        { insurancePayment: { gt: 0.01 } },
      ],
    },
    select: {
      id: true,
      period: true,
      dueDate: true,
      principalPayment: true,
      interestPayment: true,
      insurancePayment: true,
      totalPayment: true,
      principalPaidAt: true,
      interestPaidAt: true,
      insurancePaidAt: true,
      principalBankTransactionId: true,
      interestBankTransactionId: true,
      insuranceBankTransactionId: true,
      loan: { select: { id: true, label: true, lender: true } },
    },
    orderBy: { dueDate: "asc" },
  });
}

// ─── Factures fournisseurs à rapprocher ─────────────────────────────────────

export async function getSupplierInvoicesToReconcile(societyId: string) {
  if (!(await getOptionalSocietyActionContext(societyId, { module: "banque", permission: "read" }))) return [];

  const bills = await prisma.supplierInvoice.findMany({
    where: {
      societyId,
      status: { in: ["VALIDATED", "PAID"] },
      OR: [{ paymentStatus: null }, { paymentStatus: { not: "PENDING" } }],
      bankJournalEntryId: null,
      amountTTC: { not: null },
    },
    select: {
      id: true,
      supplierName: true,
      invoiceNumber: true,
      invoiceDate: true,
      chargeId: true,
      updatedAt: true,
      currency: true,
      qontoTransferId: true,
      sepaXmlStoragePath: true,
      paymentScheduledAt: true,
      paymentExecutedAt: true,
      amountTTC: true,
      dueDate: true,
      status: true,
      paymentStatus: true,
      paymentMethod: true,
      paymentReference: true,
      bankAccountId: true,
      bankJournalEntryId: true,
    },
    orderBy: [{ dueDate: "asc" }, { createdAt: "desc" }],
    take: 100,
  });
  return bills.map(({ qontoTransferId, sepaXmlStoragePath, ...bill }) => ({
    ...bill, hasTransfer: qontoTransferId != null || sepaXmlStoragePath != null,
  }));
}

// ─── Reprises de solde à rapprocher ──────────────────────────────────────────

export async function getUnreconciledBalanceAdjustments(societyId: string) {
  if (!(await getOptionalSocietyActionContext(societyId, { module: "banque", permission: "read" }))) return [];

  return prisma.tenantBalanceAdjustment.findMany({
    where: {
      societyId,
      isReconciled: false,
      amount: { gt: 0 },
    },
    select: {
      id: true,
      label: true,
      amount: true,
      dueDate: true,
      reference: true,
      periodLabel: true,
      tenant: { select: { companyName: true, firstName: true, lastName: true } },
    },
    orderBy: { dueDate: "asc" },
  });
}

// ─── Suggestions de rapprochement ───────────────────────────────────────────

export async function getBankReconciliationSuggestions(
  societyId: string,
  bankAccountId: string,
  transactionId?: string,
): Promise<BankReconciliationSuggestion[]> {
  if (!(await getOptionalSocietyActionContext(societyId, { module: "banque", permission: "read" }))) return [];

  const [transactions, payments, invoices, supplierInvoices, loanLines, journalEntries, balanceAdjustments] = await Promise.all([
    prisma.bankTransaction.findMany({
      where: {
        bankAccountId,
        ...(transactionId && { id: transactionId }),
        isReconciled: false,
        bankAccount: { societyId },
      },
      select: {
        id: true,
        amount: true,
        label: true,
        transactionDate: true,
        reconciliations: { select: { amount: true } },
      },
      orderBy: { transactionDate: "desc" },
      take: 100,
    }),
    prisma.payment.findMany({
      where: {
        isReconciled: false,
        ...BANK_PAYMENT_WHERE,
        invoice: { societyId },
      },
      select: {
        id: true,
        amount: true,
        paidAt: true,
        reference: true,
        invoice: {
          select: {
            tenant: { select: { companyName: true, firstName: true, lastName: true } },
          },
        },
      },
      take: 200,
    }),
    prisma.invoice.findMany({
      where: unpaidInvoiceWhere({ societyId, deposits: "include" }),
      select: {
        ...INVOICE_REMAINING_DUE_SELECT,
        id: true,
        invoiceNumber: true,
        invoiceType: true,
        dueDate: true,
        status: true,
        tenant: { select: { companyName: true, firstName: true, lastName: true } },
      },
      take: 200,
    }),
    prisma.supplierInvoice.findMany({
      where: {
        societyId,
        status: { in: ["VALIDATED", "PAID"] },
        OR: [{ paymentStatus: null }, { paymentStatus: { not: "PENDING" } }],
        bankJournalEntryId: null,
        amountTTC: { not: null },
        AND: [{ OR: [{ bankAccountId: null }, { bankAccountId }] }],
      },
      select: {
        id: true,
        supplierName: true,
        amountTTC: true,
        dueDate: true,
        status: true,
        paymentReference: true,
      },
      take: 200,
    }),
    prisma.loanAmortizationLine.findMany({
      where: {
        isPaid: false,
        loan: { societyId, status: "EN_COURS" },
        // Idem getUpcomingLoanLines : on ignore les lignes sans rien à payer.
        OR: [
          { principalPayment: { gt: 0.01 } },
          { interestPayment: { gt: 0.01 } },
          { insurancePayment: { gt: 0.01 } },
        ],
      },
      select: {
        id: true,
        period: true,
        dueDate: true,
        principalPayment: true,
        interestPayment: true,
        insurancePayment: true,
        totalPayment: true,
        principalPaidAt: true,
        interestPaidAt: true,
        insurancePaidAt: true,
        loan: { select: { id: true, label: true, lender: true } },
      },
      take: 200,
    }),
    prisma.journalEntry.findMany({
      where: {
        societyId,
        journalType: "BQUE",
        status: "BROUILLON", isValidated: false,
        bankTransaction: null,
      },
      select: {
        id: true,
        label: true,
        entryDate: true,
        reference: true,
        lines: {
          select: {
            debit: true,
            credit: true,
            account: { select: { code: true, label: true } },
          },
        },
      },
      take: 200,
    }),
    prisma.tenantBalanceAdjustment.findMany({
      where: { societyId, isReconciled: false, amount: { gt: 0 } },
      select: {
        id: true,
        label: true,
        amount: true,
        dueDate: true,
        tenant: { select: { companyName: true, firstName: true, lastName: true } },
      },
      take: 200,
    }),
  ]);

  const amounts = await loadOpenBankAmounts(societyId, transactions);
  return transactions.map((transaction) => {
    const { allocated, remaining } = amounts(transaction);
    const candidates: ReconciliationCandidate[] = [];
    if (!remaining) return { transactionId: transaction.id, candidates, bestCandidate: null };
    const addCandidate = (
      kind: ReconciliationCandidateKind,
      targetId: string,
      label: string,
      amount: number,
      date: Date | null,
      expectedDirection: "credit" | "debit" | "any"
    ) => {
      if ((expectedDirection === "credit" && transaction.amount <= 0) ||
          (expectedDirection === "debit" && transaction.amount >= 0)) return;
      // Seules la facture et la reprise savent consommer un reliquat.
      if (allocated > 0 && kind !== "invoice" && kind !== "balanceAdjustment") return;
      if (kind === "payment" && toCents(amount) !== remaining) return;
      if (kind === "balanceAdjustment" && toCents(amount) > remaining) return;
      const { score, reason } = computeSuggestionScore({
        transactionAmount: remaining / 100,
        candidateAmount: amount,
        transactionDate: transaction.transactionDate,
        candidateDate: date,
        transactionLabel: transaction.label,
        candidateLabel: label,
        expectedDirection,
      });
      if (score >= 55) candidates.push({
        kind, targetId, label, amount, date, score,
        reason: allocated > 0 ? `Sur le reste à affecter · ${reason}` : reason,
      });
    };

    for (const payment of payments) {
      addCandidate("payment", payment.id, tenantDisplayName(payment.invoice.tenant), payment.amount, payment.paidAt, "credit");
    }
    for (const invoice of invoices) {
      const amount = invoiceRemainingDue(invoice);
      if (amount <= UNPAID_EPSILON) continue;
      addCandidate(
        "invoice",
        invoice.id,
        `${invoice.invoiceNumber ?? "Facture"} ${tenantDisplayName(invoice.tenant)}`,
        amount,
        invoice.dueDate,
        "credit"
      );
    }
    for (const supplierInvoice of supplierInvoices) {
      if (transaction.amount >= 0 || -toCents(transaction.amount) !== toCents(supplierInvoice.amountTTC ?? 0)) continue;
      addCandidate(
        "supplierInvoice",
        supplierInvoice.id,
        supplierInvoice.supplierName ?? supplierInvoice.paymentReference ?? "Facture fournisseur",
        supplierInvoice.amountTTC ?? 0,
        supplierInvoice.dueDate,
        "debit"
      );
    }
    for (const loanLine of loanLines) {
      const match = transaction.amount < 0 ? findLoanComponentMatch(loanLine, Math.abs(transaction.amount)) : null;
      if (match) {
        addCandidate(
          "loanLine",
          loanLine.id,
          `${loanLine.loan.label} échéance ${loanLine.period}`,
          Math.abs(transaction.amount),
          loanLine.dueDate,
          "debit"
        );
      }
    }
    for (const entry of journalEntries) {
      const bankAmount = entry.lines.reduce((sum, line) => {
        if (!line.account.code.startsWith("512")) return sum;
        return sum + line.debit - line.credit;
      }, 0);
      if (toCents(bankAmount) !== toCents(transaction.amount)) continue;
      addCandidate("journalEntry", entry.id, entry.label, bankAmount, entry.entryDate, "any");
    }
    for (const adj of balanceAdjustments) {
      addCandidate(
        "balanceAdjustment",
        adj.id,
        `Reprise - ${tenantDisplayName(adj.tenant)}${adj.label ? " · " + adj.label : ""}`,
        adj.amount,
        adj.dueDate,
        "credit"
      );
    }

    const sortedCandidates = candidates.sort((a, b) => b.score - a.score).slice(0, 5);
    return {
      transactionId: transaction.id,
      candidates: sortedCandidates,
      bestCandidate: sortedCandidates[0] ?? null,
    };
  });
}

// ─── Données pour la ventilation d'un virement sur plusieurs factures ─────────

export interface AllocationCandidateInvoice {
  id: string;
  invoiceNumber: string | null;
  invoiceType: string;
  totalTTC: number;
  paidSoFar: number;
  remaining: number;
  dueDate: Date;
  status: string;
}

export interface AllocationTenantGroup {
  tenantId: string;
  tenantLabel: string;
  invoices: AllocationCandidateInvoice[];
  /** Combinaisons suggérées de factures pour ce locataire (target = transaction.amount). */
  suggestions: SuggestedAllocation[];
}

export interface AllocationContext {
  soleBeneficiaryId?: string | null;
  closedCredit?: boolean;
  transactionId: string;
  transactionAmount: number;
  transactionLabel: string;
  transactionDate: Date;
  /** Total déjà ventilé sur la transaction. */
  alreadyAllocated: number;
  /** Reste à ventiler. */
  remaining: number;
  groups: AllocationTenantGroup[];
}

/**
 * Retourne, pour une transaction donnée, les locataires candidats à la
 * ventilation (= locataires ayant des factures impayées), leurs factures et
 * une liste de suggestions automatiques de combinaisons exactes.
 *
 * Limite par défaut : 100 factures impayées les plus anciennes par locataire.
 */
export async function getAllocationContextForTransaction(
  societyId: string,
  transactionId: string,
): Promise<AllocationContext | null> {
  if (!(await getOptionalSocietyActionContext(societyId, { minRole: "COMPTABLE", module: "banque", permission: "read" }))) return null;

  const transaction = await prisma.bankTransaction.findFirst({
    where: { id: transactionId, bankAccount: { societyId } },
    select: {
      id: true,
      amount: true,
      isReconciled: true,
      label: true,
      transactionDate: true,
      reconciliations: { select: { amount: true } },
    },
  });
  if (!transaction) return null;
  if (transaction.amount <= 0) return null;

  const residual = transaction.isReconciled
    ? tenantResidual((await loadBankTransactionShares([transaction], societyId)).get(transaction.id)) : null;
  if (transaction.isReconciled && !residual) return null;
  const open = residual ? null : (await loadOpenBankAmounts(societyId, [transaction]))(transaction);
  const alreadyAllocated = open ? open.allocated / 100 : round2(transaction.amount - residual!.amount);
  const remaining = open ? open.remaining / 100 : round2(transaction.amount - alreadyAllocated);

  if (remaining <= 0) {
    return {
      transactionId: transaction.id,
      transactionAmount: transaction.amount,
      transactionLabel: transaction.label,
      transactionDate: transaction.transactionDate,
      alreadyAllocated,
      remaining: 0,
      groups: [],
    };
  }

  const prior = alreadyAllocated > 0 && !residual
    ? (await loadBankTransactionShares([transaction], societyId)).get(transaction.id) : null;
  const pendingInvoices = await prisma.invoice.findMany({
    where: { ...unpaidInvoiceWhere({ societyId, deposits: "include" }), ...(residual && { tenantId: residual.tenantId, isThirdPartyManaged: false }) },
    select: {
      ...INVOICE_REMAINING_DUE_SELECT,
      id: true,
      invoiceNumber: true,
      invoiceType: true,
      dueDate: true,
      status: true,
      tenantId: true,
      tenant: {
        select: {
          id: true,
          entityType: true,
          companyName: true,
          firstName: true,
          lastName: true,
        },
      },
    },
    orderBy: { dueDate: "asc" },
    take: 500,
  });

  const groupsByTenant = new Map<string, AllocationTenantGroup>();
  for (const inv of pendingInvoices) {
    // « Déjà réglé » = paiements + avoirs émis rattachés ; reste = règle unique.
    const remainingInv = invoiceRemainingDue(inv);
    if (remainingInv <= UNPAID_EPSILON) continue;
    const paidSoFar = round2(invoicePaidAmount(inv) + invoiceCreditedAmount(inv));

    if (!groupsByTenant.has(inv.tenantId)) {
      groupsByTenant.set(inv.tenantId, {
        tenantId: inv.tenantId,
        tenantLabel: tenantDisplayName({
          companyName: inv.tenant.companyName,
          firstName: inv.tenant.firstName,
          lastName: inv.tenant.lastName,
        }),
        invoices: [],
        suggestions: [],
      });
    }
    groupsByTenant.get(inv.tenantId)!.invoices.push({
      id: inv.id,
      invoiceNumber: inv.invoiceNumber,
      invoiceType: inv.invoiceType,
      totalTTC: inv.totalTTC,
      paidSoFar: round2(paidSoFar),
      remaining: remainingInv,
      dueDate: inv.dueDate,
      status: inv.status,
    });
  }

  // Calcul des suggestions auto-match par locataire
  for (const group of groupsByTenant.values()) {
    group.suggestions = suggestAllocations(
      remaining,
      group.invoices.map((i) => ({
        id: i.id,
        remaining: i.remaining,
        dueDate: i.dueDate,
        tenantId: group.tenantId,
      })),
      {
        toleranceExact: 0,
        maxCombinationSize: 4,
        maxResults: 3,
        // Petit excédent toléré (jusqu'à 10% du virement) pour proposer
        // les cas légèrement sous-couverts.
        allowExcessUpTo: Math.min(remaining * 0.1, 500),
      },
    );
  }

  // Trier les groupes : ceux ayant au moins une suggestion exacte d'abord.
  const groups = Array.from(groupsByTenant.values()).sort((a, b) => {
    const aExact = a.suggestions.some((s) => s.delta === 0);
    const bExact = b.suggestions.some((s) => s.delta === 0);
    if (aExact !== bExact) return aExact ? -1 : 1;
    return a.tenantLabel.localeCompare(b.tenantLabel, "fr");
  });

  return {
    transactionId: transaction.id,
    transactionAmount: transaction.amount,
    transactionLabel: transaction.label,
    transactionDate: transaction.transactionDate,
    alreadyAllocated,
    remaining,
    soleBeneficiaryId: residual?.tenantId ??
      (prior && !prior.hasIgnored && prior.byTenant.size === 1 ? [...prior.byTenant.keys()][0] : null),
    closedCredit: transaction.isReconciled,
    groups,
  };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
