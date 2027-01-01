"use client";

import { type LoanFee, LOAN_FEE_PROMPT, resolveLoanComponentMatch, AMBIGUOUS_LOAN_MESSAGE, isPositiveAccountingAmount } from "@/lib/loan-reconciliation-match";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Check, FileText, GitMerge, Loader2, Zap, Receipt, Banknote, Building2, Split } from "lucide-react";
import { Input } from "@/components/ui/input";
import Link from "next/link";
import { SupplierSplit, type Bills } from "./supplier-split";
import { matchesSearch } from "@/lib/supplier-split";
import { toCents } from "@/lib/money-cents";
import { AllocationSheet } from "./allocation-sheet";
import {
  autoReconcile,
  generateJournalEntry,
  manualReconcile,
  manualReconcileGroup,
  reconcileWithJournalEntry,
  reconcileWithInvoice,
  reconcileWithLoanLine,
  reconcileWithSupplierInvoice,
  reconcileWithBalanceAdjustment,
  closeTransactionWithSurplusCredit,
  type ReconciliationCandidate,
  type BankReconciliationSuggestion,
} from "@/actions/bank-reconciliation";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { formatDate, formatCurrency } from "@/lib/utils";

type Transaction = {
  id: string;
  transactionDate: Date;
  amount: number;
  label: string;
  reference: string | null;
  journalEntryId: string | null;
  alreadyAllocated?: number;
  remainingAmount?: number;
  isPartiallyAllocated?: boolean;
  allocatedTenants?: Array<{ id: string; name: string }>;
};
type Payment = {
  allowsRounding?: boolean;
  id: string;
  amount: number;
  paidAt: Date;
  method: string | null;
  reference: string | null;
  invoice: {
    tenant: {
      companyName: string | null;
      firstName: string | null;
      lastName: string | null;
    } | null;
  };
};
type PendingInvoice = {
  id: string;
  invoiceNumber: string | null;
  invoiceType: string;
  totalTTC: number;
  dueDate: Date;
  status: string;
  tenant: {
    companyName: string | null;
    firstName: string | null;
    lastName: string | null;
  } | null;
};
type LoanLine = {
  id: string;
  period: number;
  dueDate: Date;
  principalPayment: number;
  interestPayment: number;
  insurancePayment: number;
  totalPayment: number;
  principalPaidAt: Date | null;
  interestPaidAt: Date | null;
  insurancePaidAt: Date | null;
  principalBankTransactionId: string | null;
  interestBankTransactionId: string | null;
  insuranceBankTransactionId: string | null;
  loan: { id: string; label: string; lender: string };
};
type BalanceAdjustment = {
  id: string;
  label: string;
  amount: number;
  dueDate: Date;
  reference: string | null;
  periodLabel: string | null;
  tenant: {
    companyName: string | null;
    firstName: string | null;
    lastName: string | null;
  } | null;
};

const INVOICE_TYPE_LABELS: Record<string, string> = {
  APPEL_LOYER: "Appel de loyer",
  QUITTANCE: "Quittance",
  REGULARISATION_CHARGES: "Régul. charges",
  REFACTURATION: "Refacturation",
  AVOIR: "Avoir",
};

function tenantLabel(
  t: {
    companyName: string | null;
    firstName: string | null;
    lastName: string | null;
  } | null
): string {
  if (!t) return "—";
  return (
    t.companyName ??
    (((t.firstName ?? "") + " " + (t.lastName ?? "")).trim() || "—")
  );
}

function LoanFeeChoice({ pending, onConfirm }: {
  pending: boolean;
  onConfirm: (fee: LoanFee) => void;
}) {
  const [fee, setFee] = useState<LoanFee | null>(null);
  return (
    <fieldset disabled={pending} className="max-w-52 space-y-2 text-xs">
      <legend>{LOAN_FEE_PROMPT}</legend>
      <label className="block">
        Part à rapprocher
        <select className="mt-1 block w-full rounded border bg-background p-1"
          value={fee ?? ""} onChange={event => {
            const value = event.target.value;
            setFee(value === "interest" || value === "insurance" ? value : null);
          }}>
          <option value="">Choisir une part</option>
          <option value="interest">Intérêts</option>
          <option value="insurance">Assurance</option>
        </select>
      </label>
      <Button size="sm" type="button" disabled={!fee || pending} onClick={() => {
        if (!fee) return;
        setFee(null);
        onConfirm(fee);
      }}>Rapprocher</Button>
    </fieldset>
  );
}

function LoanComponentStatus({
  label,
  amount,
  paidAt,
}: {
  label: string;
  amount: number;
  paidAt: Date | null;
}) {
  if (!isPositiveAccountingAmount(amount)) return null;

  return (
    <span className="inline-flex items-center gap-1">
      {label} {formatCurrency(amount)}
      {paidAt && (
        <span className="inline-flex h-5 items-center rounded-full border border-border px-1 text-xs text-success">
          pointé
        </span>
      )}
    </span>
  );
}

interface ReconciliationClientProps {
  initialId?:string;
  focused?: boolean;
  societyId: string;
  bankAccountId: string;
  transactions: Transaction[];
  payments: Payment[];
  pendingInvoices: PendingInvoice[];
  loanLines: LoanLine[];
  supplierInvoices: Bills;
  suggestions: BankReconciliationSuggestion[];
  balanceAdjustments: BalanceAdjustment[];
}

export default function ReconciliationClient({
  initialId,
  focused = false,
  societyId,
  bankAccountId,
  transactions,
  payments,
  pendingInvoices,
  loanLines,
  supplierInvoices,
  suggestions,
  balanceAdjustments,
}: ReconciliationClientProps) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const confirm = useConfirm();
  const [reconcileTargetId, setReconcileTargetId] = useState<string | null>(
    null
  );
  const [generatedTx, setGeneratedTx] = useState<(typeof transactions)[number] | null>(null);
  const [journalTargetId, setJournalTargetId] = useState<string | null>(null);
  const [selectedTxId, setSelectedTxId] = useState<string | null>(initialId ?? null);
  const [allocationTxId, setAllocationTxId] = useState<string | null>(null);
  const [operationNotice, setOperationNotice] = useState<{
    type: "info" | "success" | "error";
    message: string;
  } | null>(null);

  const [checkedPaymentIds, setCheckedPaymentIds] = useState<string[]>([]);

  const [query, search] = useState("");
  const [direction, filter] = useState("all");
  const [billQuery, searchBills] = useState("");
  function resetChoice() {
    setSelectedTxId(focused ? initialId ?? null : null);
    setCheckedPaymentIds([]);
    searchBills("");
  }
  function toggleTx(id: string) {
    searchBills("");
    setOperationNotice(null);
    setGeneratedTx(null);
    setSelectedTxId((p) => (p === id ? null : id));
    setCheckedPaymentIds([]);
  }

  function togglePaymentCheck(id: string) {
    setCheckedPaymentIds((ids) =>
      ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]
    );
  }

  const selectedTx = selectedTxId ? transactions.find((t) => t.id === selectedTxId) ?? null : null;
  const checkedCents = payments
    .filter((p) => checkedPaymentIds.includes(p.id))
    .reduce((sum, p) => sum + Math.round(p.amount * 100), 0);
  const selectedTxCents = selectedTx ? Math.round(selectedTx.amount * 100) : 0;
  const remainingCents = selectedTx ? toCents(selectedTx.remainingAmount ?? selectedTx.amount) : 0;
  const canMatchPayment = remainingCents > 0 && !selectedTx?.isPartiallyAllocated;
  const groupMatches =
    !!selectedTx &&
    canMatchPayment &&
    checkedPaymentIds.length >= 2 &&
    Math.abs(checkedCents - selectedTxCents) <= 1;

  function handleReconcileGroup() {
    const transactionId = selectedTxId;
    if (!transactionId || !groupMatches) return;
    const paymentIds = [...checkedPaymentIds];
    setOperationNotice({ type: "info", message: "Rapprochement en cours..." });
    startTransition(() => {
      void (async () => {
        try {
          const result = await manualReconcileGroup(societyId, { transactionId, paymentIds });
          if (result.success) {
            const message = `${paymentIds.length} règlements rapprochés avec le virement`;
            setOperationNotice({ type: "success", message });
            setSelectedTxId(focused ? initialId ?? null : null);
            setCheckedPaymentIds([]);
            router.refresh();
          } else {
            const message = result.error ?? "Erreur rapprochement";
            setOperationNotice({ type: "error", message });
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : "Erreur rapprochement";
          setOperationNotice({ type: "error", message });
        }
      })();
    });
  }

  async function handleCreditSurplus(transactionId: string, tenant: { id: string; name: string }, amount: number) {
    const ok = await confirm({
      title: "Clôturer ce virement ?",
      description: `${formatCurrency(amount)} seront crédités au compte de ${tenant.name}.`,
      confirmLabel: "Clôturer",
    });
    if (!ok) return;
    setOperationNotice({ type: "info", message: "Clôture en cours..." });
    startTransition(() => {
      void (async () => {
        try {
          const res = await closeTransactionWithSurplusCredit(societyId, transactionId, tenant.id, toCents(amount));
          if (res.success && res.data) {
            setOperationNotice({
              type: "success",
              message: `Virement clôturé — surplus crédité. ${formatCurrency(res.data.creditedAmount)} crédités au compte locataire.`,
            });
            router.refresh();
          } else {
            setOperationNotice({ type: "error", message: res.error ?? "Erreur" });
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : "Erreur";
          setOperationNotice({ type: "error", message: msg });
        }
      })();
    });
  }

  function handleAutoReconcile() {
    setOperationNotice({ type: "info", message: "Rapprochement automatique en cours..." });
    startTransition(() => {
      void (async () => {
        try {
          const result = await autoReconcile(societyId, bankAccountId);
          if (result.success) {
            const n = result.data?.matched ?? 0;
            const message =
              n === 0
                ? "Aucun rapprochement automatique trouvé"
                : n +
                  " rapprochement" +
                  (n > 1 ? "s" : "") +
                  " effectué" +
                  (n > 1 ? "s" : "");
            setOperationNotice({ type: "success", message });
            router.refresh();
          } else {
            const message = result.error ?? "Erreur rapprochement automatique";
            setOperationNotice({ type: "error", message });
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : "Erreur rapprochement automatique";
          setOperationNotice({ type: "error", message });
        }
      })();
    });
  }

  function handleGenerateJournalEntry() {
    if (!selectedTxId) return;
    setOperationNotice(null);
    setJournalTargetId(selectedTxId);
    startTransition(async () => {
      const result = await generateJournalEntry(societyId, selectedTxId);
      if (result.success) {
        setGeneratedTx(selectedTx ?? null);
        router.refresh();
      } else {
        setOperationNotice({ type: "error", message: result.error ?? "Erreur lors de la génération de l'écriture" });
      }
      setJournalTargetId(null);
    });
  }

  async function confirmSupplier(id: string, fallback = "Facture fournisseur") {
    const bill = supplierInvoices.find(i => i.id === id);
    if (!selectedTx) return false;
    return confirm({
      title: "Solder la facture de " + formatCurrency(-selectedTx.amount) + " ?",
      description: [bill?.supplierName || fallback, bill?.invoiceNumber, selectedTx.label,
        selectedTx.journalEntryId ? "L’écriture liée sera utilisée." :
        "Une nouvelle écriture de banque sera créée. Si elle existe déjà, annulez et choisissez « Ventiler un débit fournisseur »."].filter(Boolean).join(" · "),
      confirmLabel: "Rapprocher la facture",
    });
  }

  async function handleReconcileInline(
    kind: "payment" | "invoice" | "loanLine" | "supplierInvoice" | "balanceAdjustment",
    rightId: string,
    fee?: LoanFee
  ) {
    const transactionId = selectedTxId;
    if (!transactionId) {
      const message = "Sélectionnez une transaction bancaire avant de rapprocher";
      setOperationNotice({ type: "error", message });
      return;
    }
    if (kind === "supplierInvoice" && !await confirmSupplier(rightId)) return;
    setReconcileTargetId(rightId);
    setOperationNotice({ type: "info", message: "Rapprochement en cours..." });
    startTransition(() => {
      void (async () => {
        try {
          let result;
          if (kind === "payment") {
            result = await manualReconcile(societyId, {
              transactionId,
              paymentId: rightId,
            });
          } else if (kind === "invoice") {
            result = await reconcileWithInvoice(societyId, transactionId, rightId);
          } else if (kind === "loanLine") {
            result = fee
              ? await reconcileWithLoanLine(societyId, transactionId, rightId, fee)
              : await reconcileWithLoanLine(societyId, transactionId, rightId);
          } else if (kind === "balanceAdjustment") {
            result = await reconcileWithBalanceAdjustment(societyId, transactionId, rightId);
          } else {
            result = await reconcileWithSupplierInvoice(societyId, transactionId, rightId);
          }
          if (result.success) {
            const message = "Rapprochement effectué";
            setOperationNotice({ type: "success", message });
            setSelectedTxId(focused ? initialId ?? null : null);
            // L’action revalide déjà la page. Un second chargement concurrence une navigation immédiate.
          } else {
            const message = result.error ?? "Erreur rapprochement";
            setOperationNotice({ type: "error", message });
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : "Erreur rapprochement";
          setOperationNotice({ type: "error", message });
        } finally {
          setReconcileTargetId(null);
        }
      })();
    });
  }

  async function handleApplySuggestion(candidate: ReconciliationCandidate) {
    const transactionId = selectedTxId;
    if (!transactionId) {
      const message = "Sélectionnez une transaction bancaire avant d'appliquer une suggestion";
      setOperationNotice({ type: "error", message });
      return;
    }
    if (candidate.kind === "supplierInvoice" && !await confirmSupplier(candidate.targetId, candidate.label)) return;
    if (candidate.kind === "journalEntry" && !await confirm({
      title: "Rapprocher uniquement l’écriture de banque ?",
      description: candidate.label + " · " + formatCurrency(candidate.amount) + ". Les factures associées resteront inchangées. Pour les solder avec ce débit, choisissez la ventilation fournisseur.",
      confirmLabel: "Lier uniquement l’écriture",
    })) return;
    setReconcileTargetId(candidate.targetId);
    setOperationNotice({ type: "info", message: `Application de la suggestion ${candidate.label}...` });
    startTransition(() => {
      void (async () => {
        try {
          let result;
          if (candidate.kind === "payment") {
            result = await manualReconcile(societyId, {
              transactionId,
              paymentId: candidate.targetId,
            });
          } else if (candidate.kind === "invoice") {
            result = await reconcileWithInvoice(societyId, transactionId, candidate.targetId);
          } else if (candidate.kind === "loanLine") {
            result = await reconcileWithLoanLine(societyId, transactionId, candidate.targetId);
          } else if (candidate.kind === "supplierInvoice") {
            result = await reconcileWithSupplierInvoice(societyId, transactionId, candidate.targetId);
          } else if (candidate.kind === "balanceAdjustment") {
            result = await reconcileWithBalanceAdjustment(societyId, transactionId, candidate.targetId);
          } else {
            result = await reconcileWithJournalEntry(societyId, transactionId, candidate.targetId);
          }

          if (result.success) {
            const message = "Suggestion appliquée";
            setOperationNotice({ type: "success", message });
            setSelectedTxId(focused ? initialId ?? null : null);
            router.refresh();
          } else {
            const message = result.error ?? "Impossible d'appliquer la suggestion";
            setOperationNotice({ type: "error", message });
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : "Impossible d'appliquer la suggestion";
          setOperationNotice({ type: "error", message });
        } finally {
          setReconcileTargetId(null);
        }
      })();
    });
  }

  const totalRight =
    payments.length + pendingInvoices.length + loanLines.length + supplierInvoices.length + balanceAdjustments.length;
  const suggestionsByTransaction = new Map(
    suggestions.map((suggestion) => [suggestion.transactionId, suggestion])
  );
  const selectedSuggestion = selectedTxId ? suggestionsByTransaction.get(selectedTxId) : null;

  const visible = transactions.filter(t =>
    (direction === "all" || (direction === "debit" && t.amount < 0) || (direction === "credit" && t.amount > 0) ||
      (direction === "manual" && !suggestionsByTransaction.get(t.id)?.bestCandidate)) &&
    matchesSearch(query, [t.label, t.reference, formatDate(t.transactionDate)], t.amount));
  const exact = (n: number | null) => !!selectedTx && selectedTx.amount < 0 && toCents(n ?? 0) === -toCents(selectedTx.amount);
  const bills = supplierInvoices.filter(i => (!i.bankAccountId || i.bankAccountId === bankAccountId) && matchesSearch(billQuery, [i.supplierName, i.invoiceNumber, i.paymentReference], i.amountTTC ?? 0))
    .sort((a,b) => Number(exact(b.amountTTC)) - Number(exact(a.amountTTC)));
  if (transactions.length === 0 && totalRight === 0) {
    return (
      <Card>
        <CardContent className="flex flex-col items-center justify-center py-12">
          <GitMerge className="h-12 w-12 text-success mb-4" />
          <h3 className="text-lg font-semibold mb-2">Tout est à jour !</h3>
          <p className="text-sm text-muted-foreground">
            Toutes les transactions et paiements sont rapprochés.
          </p>
        </CardContent>
      </Card>
    );
  }

const KIND_LABELS: Record<string, string> = {
  payment: "règlement",
  invoice: "loyer / facture",
  loanLine: "prêt",
  supplierInvoice: "fournisseur",
  balanceAdjustment: "reprise de solde",
};

  const reconcileBtn = (
    kind: "payment" | "invoice" | "loanLine" | "supplierInvoice" | "balanceAdjustment",
    id: string
  ) => (
    <Button
      size="sm"
      onClick={(e) => {
        e.stopPropagation();
        handleReconcileInline(kind, id);
      }}
      disabled={isPending}
      className="shrink-0 h-7 text-xs gap-1 px-2.5"
    >
      {isPending && reconcileTargetId === id ? (
        <Loader2 className="h-3 w-3 animate-spin" />
      ) : (
        <Check className="h-3 w-3" />
      )}
      Rapprocher
    </Button>
  );

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <p className="text-sm text-muted-foreground">
          {selectedTx ? (
            <>
              Transaction sélectionnée :{" "}
              <span className="font-medium text-foreground">
                {selectedTx.label}
              </span>{" "}
              (
              <span
                className={
                  "font-medium tabular-nums " +
                  (selectedTx.amount >= 0
                    ? "text-success"
                    : "text-destructive")
                }
              >
                {selectedTx.amount >= 0 ? "+" : ""}
                {formatCurrency(selectedTx.amount)}
                {selectedTx.isPartiallyAllocated && ` · Disponible ${formatCurrency(remainingCents / 100)}`}
              </span>
              )
            </>
          ) : (
            "Sélectionnez une opération, puis choisissez l’élément à rapprocher."
          )}
        </p>
        {operationNotice && (
          <div
            role={operationNotice.type === "error" ? "alert" : "status"}
            aria-atomic="true"
            className={
              "w-full min-w-0 rounded-md border px-3 py-2 text-sm [overflow-wrap:anywhere] " +
              (operationNotice.type === "error"
                ? "border-destructive/40 bg-destructive/10 text-destructive"
                : operationNotice.type === "success"
                  ? "border-success-border bg-success-soft text-success"
                  : "border-border bg-muted/40 text-muted-foreground")
            }
          >
            {operationNotice.message}
          </div>
        )}
        {!focused && <Button
          onClick={handleAutoReconcile}
          disabled={isPending}
          variant="outline"
        >
          {isPending && !reconcileTargetId ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Zap className="h-4 w-4" />
          )}
          Rapprochement automatique
        </Button>}
        {selectedTx && (
          selectedTx.journalEntryId || generatedTx === selectedTx ? (
            <Badge role="status" variant="outline" className="gap-1.5">
              <FileText className="h-3.5 w-3.5" />
              Écriture BQUE générée
            </Badge>
          ) : (
            <Button
              onClick={handleGenerateJournalEntry}
              disabled={isPending}
              variant="outline"
            >
              {journalTargetId === selectedTx.id ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <FileText className="h-4 w-4" />
              )}
              Générer écriture BQUE
            </Button>
          )
        )}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        {/* Colonne gauche : Transactions */}
        <Card>
          <CardHeader>
            <CardTitle className="text-base flex items-center gap-2">
              <Banknote className="h-4 w-4 text-muted-foreground" />
              Opérations ({visible.length}/{transactions.length})
            </CardTitle>
            <div className="flex flex-wrap gap-2">
              <Input type="search" className="flex-1 min-w-36" aria-label="Rechercher une opération" placeholder="Libellé, référence, date, montant…" value={query} onChange={e => {search(e.target.value); resetChoice();}} />
              <select aria-label="Filtrer les opérations" value={direction} onChange={e => {filter(e.target.value); resetChoice();}} className="rounded-md border bg-background px-2 text-sm">
                <option value="all">Toutes</option><option value="debit">Débits</option><option value="credit">Crédits</option><option value="manual">Sans suggestion</option>
              </select>
            </div>
          </CardHeader>
          <CardContent className="p-0 max-h-[600px] overflow-y-auto">
            {suggestions.length < transactions.length && <p className="px-4 pb-2 text-xs text-muted-foreground">Suggestions calculées sur les {suggestions.length} dernières opérations.</p>}
            {visible.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-6">
                Aucune opération pour cette sélection
              </p>
            ) : (
              <div className="divide-y">
                {visible.map((tx) => (
                  <div
                    key={tx.id}
                    className={
                      "border-l-3 transition-colors " +
                      (selectedTxId === tx.id
                        ? "bg-primary/10 border-primary"
                        : "hover:bg-muted/50 border-transparent")
                    }
                  >
                    <button
                      aria-pressed={tx.id === selectedTxId} onClick={() => { if (!focused) toggleTx(tx.id); }}
                      className="w-full flex items-center justify-between p-4 text-left"
                    >
                      <div>
                        <p className="text-sm font-medium">{tx.label}</p>
                        <p className="text-xs text-muted-foreground">
                          {formatDate(tx.transactionDate)}
                          {tx.reference && ` · ${tx.reference}`}
                        </p>
                        {tx.journalEntryId && (
                          <Badge variant="outline" className="mt-2 gap-1 text-xs">
                            <FileText className="h-3 w-3" />
                            BQUE
                          </Badge>
                        )}
                        {suggestionsByTransaction.get(tx.id)?.bestCandidate && (
                          <Badge variant="warning" className="mt-2 ml-1 text-xs">
                            Suggestion {suggestionsByTransaction.get(tx.id)?.bestCandidate?.score}%
                          </Badge>
                        )}
                        {tx.isPartiallyAllocated && typeof tx.remainingAmount === "number" && tx.remainingAmount > 0 && (
                          <Badge variant="warning" className="mt-2 ml-1 text-xs">
                            Partiel : {formatCurrency(tx.alreadyAllocated ?? 0)} / {formatCurrency(tx.amount)} · reste {formatCurrency(tx.remainingAmount)}
                          </Badge>
                        )}
                      </div>
                      <span
                        className={
                          "text-sm font-medium tabular-nums " +
                          (tx.amount >= 0
                            ? "text-success"
                            : "text-destructive")
                        }
                      >
                        {tx.amount >= 0 ? "+" : ""}
                        {formatCurrency(tx.amount)}
                      </span>
                    </button>
                    {tx.isPartiallyAllocated &&
                      typeof tx.remainingAmount === "number" &&
                      tx.remainingAmount > 0.005 &&
                      tx.allocatedTenants?.map(tenant => (
                        <div key={tenant.id} className="px-4 pb-3 flex items-center gap-2 text-xs">
                          <Button
                            className="h-auto min-h-9 max-w-full whitespace-normal"
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={isPending}
                            onClick={() => handleCreditSurplus(tx.id, tenant, tx.remainingAmount!)}
                          >
                            Clôturer en créditant {formatCurrency(tx.remainingAmount!)} à {tenant.name}
                          </Button>
                        </div>
                      ))}
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Colonne droite : Éléments à rapprocher */}
        <Card>
          <CardHeader className="pb-0">
            <CardTitle className="text-base flex items-center gap-2">
              <Receipt className="h-4 w-4 text-muted-foreground" />
              Éléments à rapprocher
            </CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            {selectedTx && remainingCents > 0 && (
              <div className="border-b border-border/60 px-4 py-3">
                <Button
                  variant="outline"
                  size="sm"
                  className="h-auto min-h-9 w-full whitespace-normal"
                  onClick={() => setAllocationTxId(selectedTx.id)}
                >
                  <Split className="h-3.5 w-3.5" />
                  Ventiler ce virement sur plusieurs factures
                </Button>
                <p className="mt-1.5 text-xs text-muted-foreground">
                  Pour un virement couvrant plusieurs loyers ou avec trop-perçu
                </p>
              </div>
            )}
            {selectedTx && selectedTx.amount < 0 && !selectedTx.journalEntryId && (
              <div className="px-4 py-3 border-b">
                <SupplierSplit key={selectedTx.id} bank={selectedTx} invoices={supplierInvoices} societyId={societyId} bankAccountId={bankAccountId} done={() => {resetChoice();router.refresh();}} />
                <p className="mt-2 text-xs text-muted-foreground">Pour plusieurs factures ou régularisations sur une écriture bancaire existante.</p>
              </div>
            )}
            {selectedSuggestion?.bestCandidate && (
              <div className="border-b border-border/60 px-4 py-3">
                <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  Suggestions
                </p>
                <div className="mt-2 space-y-2">
                  {selectedSuggestion.candidates.slice(0, 3).map((candidate) => (
                    <button
                      key={`${candidate.kind}-${candidate.targetId}`}
                      type="button"
                      onClick={() => handleApplySuggestion(candidate)}
                      disabled={isPending}
                      className="flex w-full flex-wrap items-center justify-between gap-2 rounded-lg bg-warning-soft/60 p-3 text-left transition-colors hover:bg-warning-soft disabled:cursor-not-allowed disabled:opacity-70"
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-medium">{candidate.label}</p>
                        <p className="text-xs text-muted-foreground">
                          {KIND_LABELS[candidate.kind] ?? candidate.kind} · {candidate.reason}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <Badge variant="warning">{candidate.score}%</Badge>
                        <span className="inline-flex h-8 items-center justify-center gap-2 rounded-md border border-input bg-background px-3 text-sm font-medium shadow-xs">
                          {isPending && reconcileTargetId === candidate.targetId ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Check className="h-3.5 w-3.5" />
                          )}
                          Appliquer
                        </span>
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            )}
            <Tabs key={selectedTxId ?? "none"} defaultValue={selectedTx && selectedTx.amount < 0 ? "suppliers" : selectedTx?.isPartiallyAllocated ? "invoices" : "payments"} className="w-full">
              <div className="px-4 pt-4">
                <TabsList className="w-full h-auto flex-wrap">
                  <TabsTrigger value="payments" className="flex-1 gap-1.5">
                    Règlements
                    {payments.length > 0 && (
                      <Badge
                        variant="secondary"
                        className="text-xs px-1.5 py-0 h-4"
                      >
                        {payments.length}
                      </Badge>
                    )}
                  </TabsTrigger>
                  <TabsTrigger value="invoices" className="flex-1 gap-1.5">
                    Loyers
                    {pendingInvoices.length > 0 && (
                      <Badge className="text-xs px-1.5 py-0 h-4 bg-info-soft text-info hover:bg-info-soft">
                        {pendingInvoices.length}
                      </Badge>
                    )}
                  </TabsTrigger>
                  <TabsTrigger value="loans" className="flex-1 gap-1.5">
                    Prêts
                    {loanLines.length > 0 && (
                      <Badge className="text-xs px-1.5 py-0 h-4 bg-warning-soft text-warning hover:bg-warning-soft">
                        {loanLines.length}
                      </Badge>
                    )}
                  </TabsTrigger>
                  <TabsTrigger value="suppliers" className="flex-1 gap-1.5">
                    Fournisseurs
                    {supplierInvoices.length > 0 && (
                      <Badge className="text-xs px-1.5 py-0 h-4 bg-warning-soft text-warning hover:bg-warning-soft">
                        {supplierInvoices.length}
                      </Badge>
                    )}
                  </TabsTrigger>
                  <TabsTrigger value="adjustments" className="flex-1 gap-1.5">
                    Reprises
                    {balanceAdjustments.length > 0 && (
                      <Badge className="text-xs px-1.5 py-0 h-4 bg-highlight-soft text-highlight hover:bg-highlight-soft">
                        {balanceAdjustments.length}
                      </Badge>
                    )}
                  </TabsTrigger>
                </TabsList>
              </div>

              {/* Paiements */}
              <TabsContent value="payments" className="mt-0 max-h-[520px] overflow-y-auto">
                {selectedTx?.isPartiallyAllocated && remainingCents > 0 && (
                  <p className="p-3 text-sm text-muted-foreground">
                    Ce virement est déjà partiellement affecté. Ventilez les {formatCurrency(remainingCents / 100)} restants sur des factures ou une reprise de solde.
                  </p>
                )}
                {payments.length === 0 ? (
                  <p className="text-sm text-muted-foreground text-center py-6">
                    Aucun règlement à rapprocher
                  </p>
                ) : (
                  <div className="divide-y">
                    {canMatchPayment && (
                      <div className="flex flex-wrap items-center justify-between gap-2 p-3 bg-muted/40 text-xs">
                        <span className="text-muted-foreground">
                          Un seul virement pour plusieurs règlements ? Cochez-les : le total doit être égal au montant du virement.
                          {checkedPaymentIds.length > 0 &&
                            ` Coché : ${formatCurrency(checkedCents / 100)} sur ${formatCurrency(selectedTxCents / 100)}.`}
                        </span>
                        {checkedPaymentIds.length >= 2 && (
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 text-xs"
                            disabled={isPending || !groupMatches}
                            onClick={handleReconcileGroup}
                          >
                            Rapprocher les {checkedPaymentIds.length} règlements cochés
                          </Button>
                        )}
                      </div>
                    )}
                    {payments.map((p) => (
                      <div
                        key={p.id}
                        className="flex items-center justify-between p-4 hover:bg-muted/50 transition-colors"
                      >
                        {canMatchPayment && (
                          <input
                            type="checkbox"
                            className="mr-3 h-4 w-4 shrink-0"
                            aria-label={`Cocher le règlement de ${formatCurrency(p.amount)} du ${formatDate(p.paidAt)}`}
                            checked={checkedPaymentIds.includes(p.id)}
                            onChange={() => togglePaymentCheck(p.id)}
                          />
                        )}
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium">
                            {tenantLabel(p.invoice.tenant)}
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {formatDate(p.paidAt)}
                            {p.method && ` · ${p.method}`}
                            {p.reference && ` · ${p.reference}`}
                          </p>
                        </div>
                        <div className="flex items-center gap-3 ml-2 shrink-0">
                          <span className="text-sm font-medium tabular-nums text-success">
                            {formatCurrency(p.amount)}
                          </span>
                          {canMatchPayment && Math.abs(toCents(p.amount) - remainingCents) <= (p.allowsRounding ? 1 : 0) && reconcileBtn("payment", p.id)}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </TabsContent>

              {/* Factures / Loyers */}
              <TabsContent value="invoices" className="mt-0 max-h-[520px] overflow-y-auto">
                {pendingInvoices.length === 0 ? (
                  <p className="text-sm text-muted-foreground text-center py-6">
                    Aucune facture en attente
                  </p>
                ) : (
                  <div className="divide-y">
                    {pendingInvoices.map((inv) => {
                      const isOverdue = inv.status === "EN_RETARD";
                      return (
                        <div
                          key={inv.id}
                          className="flex items-center justify-between p-4 hover:bg-muted/50 transition-colors"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <p className="text-sm font-medium truncate">
                                {tenantLabel(inv.tenant)}
                              </p>
                              <Badge
                                variant="outline"
                                className="text-xs px-1.5 py-0 h-4 text-info border-info-border shrink-0"
                              >
                                {INVOICE_TYPE_LABELS[inv.invoiceType] ??
                                  inv.invoiceType}
                              </Badge>
                              {isOverdue && (
                                <Badge
                                  variant="destructive"
                                  className="text-xs px-1.5 py-0 h-4 shrink-0"
                                >
                                  En retard
                                </Badge>
                              )}
                            </div>
                            <p className="text-xs text-muted-foreground">
                              {inv.invoiceNumber} · Éch.{" "}
                              {formatDate(inv.dueDate)}
                            </p>
                          </div>
                          <div className="flex items-center gap-3 ml-2 shrink-0">
                            <span className="text-sm font-medium tabular-nums text-info">
                              {formatCurrency(inv.totalTTC)}
                            </span>
                            {remainingCents > 0 && reconcileBtn("invoice", inv.id)}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </TabsContent>

              {/* Échéances de prêts */}
              <TabsContent value="loans" className="mt-0 max-h-[520px] overflow-y-auto">
                {loanLines.length === 0 ? (
                  <p className="text-sm text-muted-foreground text-center py-6">
                    Aucune échéance de prêt en attente
                  </p>
                ) : (
                  <div className="divide-y">
                    {loanLines.map((line) => {
                      const match = remainingCents < 0 && !selectedTx?.isPartiallyAllocated
                        ? resolveLoanComponentMatch(line, -remainingCents / 100) : null;
                      return (
                        <div
                          key={line.id}
                          className="flex flex-col gap-3 p-4 sm:flex-row sm:items-start sm:justify-between hover:bg-muted/50 transition-colors"
                        >
                          <div className="min-w-0 [overflow-wrap:anywhere] sm:flex-1">
                            <p className="text-sm font-medium">
                              {line.loan.label}
                            </p>
                            <p className="text-xs text-muted-foreground">
                              {line.loan.lender} · Éch. n°
                              {line.period} · {formatDate(line.dueDate)}
                            </p>
                            <p className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-muted-foreground">
                              <LoanComponentStatus label="Capital" amount={line.principalPayment} paidAt={line.principalPaidAt} />
                              <LoanComponentStatus label="Intérêts" amount={line.interestPayment} paidAt={line.interestPaidAt} />
                              <LoanComponentStatus label="Ass." amount={line.insurancePayment} paidAt={line.insurancePaidAt} />
                            </p>
                          </div>
                          <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 sm:justify-end sm:max-w-[55%]">
                            <span className="text-sm font-medium tabular-nums text-warning">
                              {formatCurrency(line.totalPayment)}
                            </span>
                            {remainingCents < 0 && (match === "chooseFee"
                              ? <LoanFeeChoice key={selectedTxId} pending={reconcileTargetId !== null || isPending}
                                  onConfirm={fee => handleReconcileInline("loanLine", line.id, fee)} />
                              : match === "ambiguous"
                              ? <span className="max-w-48 text-xs text-warning">{AMBIGUOUS_LOAN_MESSAGE}</span>
                              : match
                              ? reconcileBtn("loanLine", line.id)
                              : <span className="text-xs text-muted-foreground">Débit incompatible avec l’échéance ou ses composantes disponibles.</span>)}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </TabsContent>

              {/* Factures fournisseurs */}
              <TabsContent value="suppliers" className="mt-0 max-h-[520px] overflow-y-auto">
                <div className="px-4 pt-3"><Input type="search" aria-label="Rechercher une facture" placeholder="Fournisseur, référence, montant…" value={billQuery} onChange={e => searchBills(e.target.value)}/></div>
                {supplierInvoices.length >= 100 && <p className="px-4 pt-2 text-xs text-muted-foreground">Recherche sur les 100 premières factures par échéance.</p>}
                {bills.length === 0 ? (
                  <p className="text-sm text-muted-foreground text-center py-6">
                    Aucune facture fournisseur à rapprocher
                  </p>
                ) : (
                  <div className="divide-y">
                    {bills.map((invoice) => (
                      <div
                        key={invoice.id}
                        className="flex items-center justify-between p-4 hover:bg-muted/50 transition-colors"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <Building2 className="h-3.5 w-3.5 text-muted-foreground" />
                            <p className="text-sm font-medium truncate">
                              {invoice.supplierName ?? "Fournisseur non renseigné"}
                            </p>
                          </div>
                          <p className="text-xs text-muted-foreground">
                            <Link className="underline text-primary" target="_blank" href={"/banque/factures-fournisseurs/" + invoice.id}>{invoice.invoiceNumber || "Facture"}</Link>
                            {invoice.chargeId && <Link className="underline ml-2" target="_blank" href={"/charges/" + invoice.chargeId}>Charge</Link>} ·{" "}
                            {invoice.dueDate ? `Éch. ${formatDate(invoice.dueDate)}` : "Échéance non renseignée"}
                            {invoice.paymentMethod && ` · ${invoice.paymentMethod}`}
                            {invoice.paymentReference && ` · ${invoice.paymentReference}`}
                            {invoice.bankJournalEntryId && " · BQUE"}
                          </p>
                        </div>
                        <div className="flex items-center gap-3 ml-2 shrink-0">
                          <span className="text-sm font-medium tabular-nums text-destructive">
                            {formatCurrency(invoice.amountTTC ?? 0)}
                          </span>
                          {exact(invoice.amountTTC) ? reconcileBtn("supplierInvoice", invoice.id) : selectedTx && selectedTx.amount < 0 &&
                            <span className="text-xs text-muted-foreground">Écart {formatCurrency(Math.abs(selectedTx.amount + (invoice.amountTTC ?? 0)))}</span>}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </TabsContent>

              {/* Reprises de solde */}
              <TabsContent value="adjustments" className="mt-0 max-h-[520px] overflow-y-auto">
                {balanceAdjustments.length === 0 ? (
                  <p className="text-sm text-muted-foreground text-center py-6">
                    Aucune reprise de solde à rapprocher
                  </p>
                ) : (
                  <div className="divide-y">
                    {balanceAdjustments.map((adj) => (
                      <div
                        key={adj.id}
                        className="flex items-center justify-between p-4 hover:bg-muted/50 transition-colors"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium">{tenantLabel(adj.tenant)}</p>
                          <p className="text-xs text-muted-foreground">
                            {adj.label}
                            {adj.periodLabel && ` · ${adj.periodLabel}`}
                            {adj.reference && ` · Réf. ${adj.reference}`}
                            {` · Éch. ${new Date(adj.dueDate).toLocaleDateString("fr-FR")}`}
                          </p>
                        </div>
                        <div className="flex items-center gap-3 ml-2 shrink-0">
                          <span className="text-sm font-medium tabular-nums text-highlight">
                            {formatCurrency(adj.amount)}
                          </span>
                          {remainingCents > 0 && toCents(adj.amount) <= remainingCents && reconcileBtn("balanceAdjustment", adj.id)}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </TabsContent>
            </Tabs>
          </CardContent>
        </Card>
      </div>

      <AllocationSheet
        societyId={societyId}
        transactionId={allocationTxId}
        onClose={() => setAllocationTxId(null)}
      />
    </div>
  );
}
