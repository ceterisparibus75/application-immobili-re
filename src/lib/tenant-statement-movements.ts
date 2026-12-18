/**
 * Construction du relevé locatif chronologique — isomorphe (client ET serveur).
 * Même source de vérité pour l'affichage dans la fiche locataire, l'export
 * CSV et la génération PDF du décompte à envoyer au locataire.
 */

import { isInvoiceInBalance } from "@/lib/balance-invoice-scope";
import { getCreditNoteAmount } from "@/actions/tenant-shared";
import { fromCents, sumCents, toCents } from "@/lib/money-cents";

export interface StatementInvoice {
  id: string;
  invoiceNumber: string | null;
  invoiceType: string;
  status: string;
  issueDate: string;
  dueDate: string;
  periodStart: string | null;
  periodEnd: string | null;
  totalTTC: number;
}

export interface StatementAdjustment {
  id: string;
  label: string;
  amount: number;
  dueDate: string;
  reference: string | null;
  periodLabel: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  notes: string | null;
  balanceAfter: number | null;
}

export interface StatementBankFlow {
  id: string;
  transactionDate: string;
  label: string;
  reference: string | null;
  transactionAmount: number;
  invoiceNumbers: string[];
  adjustmentLabels: string[];
}

export interface StatementManualPayment {
  id: string;
  paidAt: string;
  amount: number;
  method: string | null;
  reference: string | null;
  invoiceNumber: string | null;
}

export interface StatementMovement {
  date: string;
  label: string;
  type: "debit" | "credit";
  amount: number;
  balance: number;
  invoiceNumber?: string;
  status?: string;
  kind: "adjustment" | "invoice" | "payment";
  /** Solde après mouvement indiqué par le fichier importé (donnée de contrôle). */
  fileBalance?: number;
  /** Écart solde calculé − solde du fichier, quand il n'est pas nul. */
  balanceGap?: number;
}

/**
 * Règle unique du solde courant (audit Codex du 16/12/2026, A201) : le cumul
 * calculé des mouvements fait foi, partout (fiche, relevé CSV, décompte PDF,
 * `computeTenantBalances`). Le « solde après » d'une ligne importée
 * (`balanceAfter`) n'est JAMAIS substitué au cumul : il est rendu en
 * `fileBalance`, et l'écart éventuel en `balanceGap`, pour être signalé.
 */
export function applyRunningBalance<T extends { type: "debit" | "credit"; amount: number; balanceAfter?: number | null }>(
  sorted: ReadonlyArray<T>,
): Array<Omit<T, "balanceAfter"> & { balance: number; fileBalance?: number; balanceGap?: number }> {
  let runningCents = 0;
  return sorted.map((m) => {
    const cents = toCents(m.amount);
    runningCents += m.type === "debit" ? cents : -cents;
    const { balanceAfter, ...rest } = m;
    const out: Omit<T, "balanceAfter"> & { balance: number; fileBalance?: number; balanceGap?: number } = {
      ...rest,
      balance: runningCents / 100,
    };
    if (typeof balanceAfter === "number") {
      const fileCents = toCents(balanceAfter);
      out.fileBalance = fileCents / 100;
      if (fileCents !== runningCents) out.balanceGap = (runningCents - fileCents) / 100;
    }
    return out;
  });
}

/** Nombre de lignes dont le solde du fichier importé diffère du cumul calculé. */
export function countBalanceGaps(movements: ReadonlyArray<{ balanceGap?: number }>): number {
  return movements.filter((m) => typeof m.balanceGap === "number").length;
}

const INVOICE_TYPE_LABELS: Record<string, string> = {
  APPEL_LOYER: "Appel de loyer",
  QUITTANCE: "Quittance",
  REGULARISATION_CHARGES: "Régularisation",
  REFACTURATION: "Refacturation",
  AVOIR: "Avoir",
};

function formatPeriod(start: string | null, end: string | null): string {
  if (!start || !end) return "";
  const sd = new Date(start);
  const ed = new Date(end);
  const sameYear = sd.getFullYear() === ed.getFullYear();
  const sameMonth = sameYear && sd.getMonth() === ed.getMonth();
  const month = sd.toLocaleDateString("fr-FR", { month: "short" });
  const year = sd.getFullYear();
  if (sameMonth) return `${month} ${year}`;
  const monthEnd = ed.toLocaleDateString("fr-FR", { month: "short" });
  if (sameYear) return `${month} – ${monthEnd} ${year}`;
  return `${month} ${year} – ${monthEnd} ${ed.getFullYear()}`;
}

export function buildStatementMovements(
  invoices: StatementInvoice[],
  adjustments: StatementAdjustment[],
  bankFlows: StatementBankFlow[],
  manualPayments: StatementManualPayment[],
): StatementMovement[] {
  type Raw = Omit<StatementMovement, "balance"> & {
    balanceAfter?: number | null;
  };
  const movements: Raw[] = [];

  for (const adjustment of adjustments) {
    const period = adjustment.periodLabel || formatPeriod(adjustment.periodStart, adjustment.periodEnd);
    const suffix = [
      period ? `Période ${period}` : null,
      adjustment.reference ? `Réf. ${adjustment.reference}` : null,
      adjustment.notes,
    ].filter(Boolean).join(" · ");
    movements.push({
      date: adjustment.dueDate,
      label: suffix ? `${adjustment.label} — ${suffix}` : adjustment.label,
      type: adjustment.amount >= 0 ? "debit" : "credit",
      amount: Math.abs(adjustment.amount),
      balanceAfter: adjustment.balanceAfter,
      kind: "adjustment",
    });
  }

  for (const inv of invoices) {
    if (!isInvoiceInBalance(inv)) continue; // règle unique des pièces comptées

    const typeLabel = INVOICE_TYPE_LABELS[inv.invoiceType] ?? inv.invoiceType;
    const period = formatPeriod(inv.periodStart, inv.periodEnd);
    const label = period ? `${typeLabel} — ${period}` : typeLabel;

    if (inv.invoiceType === "AVOIR") {
      movements.push({
        date: inv.issueDate,
        label,
        type: "credit",
        amount: getCreditNoteAmount(inv.totalTTC),
        invoiceNumber: inv.invoiceNumber ?? undefined,
        status: inv.status,
        kind: "invoice",
      });
    } else {
      movements.push({
        date: inv.issueDate,
        label,
        type: "debit",
        amount: inv.totalTTC,
        invoiceNumber: inv.invoiceNumber ?? undefined,
        status: inv.status,
        kind: "invoice",
      });
    }
  }

  for (const flow of bankFlows) {
    const covers = [...flow.invoiceNumbers, ...flow.adjustmentLabels];
    const coversTag = covers.length ? ` (règle ${covers.join(", ")})` : "";
    const refBits = flow.reference ? ` — Réf: ${flow.reference}` : "";
    movements.push({
      date: flow.transactionDate,
      label: `Virement ${flow.label}${refBits}${coversTag}`,
      type: "credit",
      amount: flow.transactionAmount,
      kind: "payment",
    });
  }

  for (const p of manualPayments) {
    const methodBits = p.method ? ` (${p.method})` : "";
    const refBits = p.reference ? ` — Réf: ${p.reference}` : "";
    const invoiceBits = p.invoiceNumber ? ` — ${p.invoiceNumber}` : "";
    movements.push({
      date: p.paidAt,
      label: `Paiement manuel${invoiceBits}${methodBits}${refBits}`,
      type: "credit",
      amount: p.amount,
      kind: "payment",
    });
  }

  movements.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());

  return applyRunningBalance(movements);
}

export function summarizeStatement(movements: StatementMovement[]): {
  totalDebit: number;
  totalCredit: number;
  balance: number;
} {
  // Centimes (règle unique `money-cents.ts`) : total débit − total crédit = solde.
  return {
    totalDebit: fromCents(sumCents(movements.filter((m) => m.type === "debit").map((m) => m.amount))),
    totalCredit: fromCents(sumCents(movements.filter((m) => m.type !== "debit").map((m) => m.amount))),
    balance: movements.length > 0 ? movements[movements.length - 1].balance : 0,
  };
}
