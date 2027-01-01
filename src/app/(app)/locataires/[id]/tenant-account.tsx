"use client";

import { quotedCsvText } from "@/lib/export-csv";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  ArrowDownCircle,
  ArrowUpCircle,
  CheckCircle2,
  Copy,
  Download,
  Eye,
  FileSpreadsheet,
  Loader2,
  Plus,
  Receipt,
  Trash2,
  TriangleAlert,
  Upload,
  Wallet,
} from "lucide-react";
import { readActiveSocietyCookie } from "@/lib/active-society-cookie";
import { canReleaseStatement, confirmStatementViewer } from "./statement-access";
import { useEffect, useRef, useState, useTransition } from "react";
import {
  cancelTenantLedgerImport,
  createTenantBalanceAdjustment,
  importTenantLedgerStatement,
  previewTenantLedgerImport,
} from "@/actions/tenant-mutations";
import {
  formatIsoDayFr,
  openingBalanceLabel,
  parseLedgerRows,
  type LedgerRowError,
  type ParsedLedgerLine,
} from "@/lib/tenant-ledger-import";
import { applyRunningBalance, countBalanceGaps } from "@/lib/tenant-statement-movements";
import { creditedUnassigned } from "@/lib/tenant-unassigned";
import { signedBalance } from "@/lib/money-cents";
import { BALANCE_EXCLUSION_LABELS, isInvoiceInBalance, type BalanceExclusionReason } from "@/lib/balance-invoice-scope";
import type { TenantLedgerImportAnalysis } from "@/lib/tenant-ledger-import-server";
import { duplicateInvoiceAsDraft, validateInvoice } from "@/actions/invoice";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { InvoiceStatusBadge } from "@/components/ui/status-badge";
import { INVOICE_STATUS_LABELS, INVOICE_STATUS_TONES } from "@/lib/labels/invoice-status";
import { statusDisplay } from "@/lib/labels/status-tone";

interface Payment {
  id: string;
  amount: number;
  paidAt: string;
  method: string | null;
  reference: string | null;
}

interface AccountInvoice {
  id: string;
  invoiceNumber: string | null;
  invoiceType: string;
  status: string;
  issueDate: string;
  dueDate: string;
  periodStart: string | null;
  periodEnd: string | null;
  totalHT: number;
  totalVAT: number;
  totalTTC: number;
  payments: Payment[];
}

interface BalanceAdjustment {
  id: string;
  label: string;
  amount: number;
  dueDate: string;
  notes: string | null;
  reference: string | null;
  periodLabel: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  balanceAfter: number | null;
  source: string;
  importBatchId?: string | null;
  createdAt?: string;
  isReconciled?: boolean;
  reconciledAt?: string | null;
  reconciledBankTransactionId?: string | null;
  bankTransaction?: {
    id: string;
    transactionDate: string;
    amount: number;
    label: string;
    reference: string | null;
  } | null;
}

interface BankOverpayment {
  id: string;
  transactionDate: string;
  label: string;
  reference: string | null;
  transactionAmount: number;
  allocatedToTenant: number;
  unallocated: number;
  invoiceNumbers: string[];
}

interface BankFlow {
  id: string;
  transactionDate: string;
  label: string;
  reference: string | null;
  /** Part du virement revenant à ce locataire (règle du 17/12/2026). */
  transactionAmount: number;
  /** Montant total du virement, quand il est réparti entre plusieurs locataires. */
  fullTransactionAmount?: number;
  invoiceNumbers: string[];
  adjustmentLabels: string[];
}

interface ManualPayment {
  id: string;
  paidAt: string;
  amount: number;
  method: string | null;
  reference: string | null;
  invoiceNumber: string | null;
}

interface EchoPayment extends ManualPayment {
  /** Virement compté qui écarte ce paiement (même référence). */
  echoOf?: {
    transactionDate: string;
    reference: string;
    label: string;
    /** Faux si le virement n'apparaît pas dans les virements du compte (sortant ou part nulle). */
    shownInFlows: boolean;
  } | null;
}

interface ExcludedPayment extends ManualPayment {
  invoiceStatus: string;
  reason: BalanceExclusionReason;
  bankTransaction: { transactionDate: string; reference: string | null; amount: number } | null;
}

interface TenantAccountProps {
  viewer: string;
  tenantId: string;
  societyId: string;
  invoices: AccountInvoice[];
  adjustments: BalanceAdjustment[];
  bankOverpayments: BankOverpayment[];
  bankFlows: BankFlow[];
  manualPayments: ManualPayment[];
  /** Paiements manuels écartés comme écho d'un virement compté (règle de la liste, 18/12/2026). */
  echoPayments?: EchoPayment[];
  /** Règlements de pièces hors solde : facture annulée, brouillon, quittance (décision du 18/12/2026). */
  excludedPayments?: ExcludedPayment[];
  balance: number;
  tenantName: string;
}

const INVOICE_TYPE_LABELS: Record<string, string> = {
  APPEL_LOYER: "Appel de loyer",
  QUITTANCE: "Quittance",
  REGULARISATION_CHARGES: "Régularisation",
  REFACTURATION: "Refacturation",
  AVOIR: "Avoir",
};

type InvoiceFilter = "ALL" | "DRAFTS" | "PENDING" | "ISSUED" | "OVERDUE" | "CREDITS";

const INVOICE_FILTERS: Array<{ value: InvoiceFilter; label: string }> = [
  { value: "ALL", label: "Toutes" },
  { value: "DRAFTS", label: "Brouillons" },
  { value: "PENDING", label: "En attente" },
  { value: "ISSUED", label: "Émises" },
  { value: "OVERDUE", label: "En retard" },
  { value: "CREDITS", label: "Avoirs" },
];

function formatDate(dateStr: string): string {
  return new Date(dateStr).toLocaleDateString("fr-FR");
}

function formatCurrency(amount: number): string {
  return amount.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function getCreditNoteAmount(amount: number): number {
  return Math.abs(amount);
}

function formatPeriod(start: string | null, end: string | null): string {
  if (!start) return "";
  const s = new Date(start);
  const e = end ? new Date(end) : null;
  const mois = s.toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
  if (!e || s.getMonth() === e.getMonth()) return mois;
  return `${s.toLocaleDateString("fr-FR", { month: "short" })} - ${e.toLocaleDateString("fr-FR", { month: "short", year: "numeric" })}`;
}

function getInvoiceAmount(invoice: AccountInvoice): number {
  return invoice.invoiceType === "AVOIR" ? -getCreditNoteAmount(invoice.totalTTC) : invoice.totalTTC;
}

function matchesInvoiceFilter(invoice: AccountInvoice, filter: InvoiceFilter): boolean {
  switch (filter) {
    case "DRAFTS":
      return invoice.status === "BROUILLON";
    case "PENDING":
      return invoice.status === "EN_ATTENTE";
    case "ISSUED":
      return !["BROUILLON", "ANNULEE"].includes(invoice.status);
    case "OVERDUE":
      return invoice.status === "EN_RETARD" || invoice.status === "RELANCEE";
    case "CREDITS":
      return invoice.invoiceType === "AVOIR";
    default:
      return true;
  }
}

function matchesInvoiceSearch(invoice: AccountInvoice, search: string): boolean {
  const query = search.trim().toLowerCase();
  if (!query) return true;
  const period = formatPeriod(invoice.periodStart, invoice.periodEnd);
  const haystack = [
    invoice.invoiceNumber ?? "brouillon",
    INVOICE_TYPE_LABELS[invoice.invoiceType] ?? invoice.invoiceType,
    statusDisplay(INVOICE_STATUS_LABELS, INVOICE_STATUS_TONES, invoice.status).label,
    period,
    formatCurrency(getInvoiceAmount(invoice)),
  ].join(" ").toLowerCase();
  return haystack.includes(query);
}

/**
 * Construit les mouvements chronologiques pour le relevé locatif.
 * Chaque facture = débit (ou crédit si avoir), chaque paiement = crédit.
 */
function buildMovements(
  invoices: AccountInvoice[],
  adjustments: BalanceAdjustment[],
  bankOverpayments: BankOverpayment[] = [],
  bankFlows: BankFlow[] = [],
  manualPayments: ManualPayment[] = [],
) {
  const movements: Array<{
    date: string;
    label: string;
    type: "debit" | "credit";
    amount: number;
    invoiceId?: string;
    invoiceNumber?: string;
    status?: string;
    balanceAfter?: number | null;
    kind?: "adjustment" | "invoice" | "payment" | "overpayment";
  }> = [];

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

    // Note : quand la reprise est réconciliée à un virement bancaire, son
    // montant est déjà inclus dans le total du virement affiché plus bas
    // (bankFlows.transactionAmount). On ne pousse plus de ligne « Paiement
    // reprise » séparée pour éviter le double comptage.
  }

  for (const inv of invoices) {
    if (!isInvoiceInBalance(inv)) continue;

    const typeLabel = INVOICE_TYPE_LABELS[inv.invoiceType] ?? inv.invoiceType;
    const period = formatPeriod(inv.periodStart, inv.periodEnd);
    const label = period ? `${typeLabel} — ${period}` : typeLabel;

    if (inv.invoiceType === "AVOIR") {
      movements.push({
        date: inv.issueDate,
        label,
        type: "credit",
        amount: getCreditNoteAmount(inv.totalTTC),
        invoiceId: inv.id,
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
        invoiceId: inv.id,
        invoiceNumber: inv.invoiceNumber ?? undefined,
        status: inv.status,
        kind: "invoice",
      });
    }

    // On ne pousse PLUS les inv.payments comme des lignes séparées : les
    // règlements bancaires sont désormais affichés au montant réel du
    // virement (une ligne par BankTransaction, cf. bankFlows).
  }

  // Flux bancaires reçus : une ligne par virement, à la part revenant à ce
  // locataire (pas de fractionnement par facture ; un virement réparti entre
  // plusieurs locataires n'est compté que pour sa part — règle du 17/12/2026).
  // Les factures couvertes sont listées dans le libellé pour la traçabilité.
  for (const flow of bankFlows) {
    const covers = [
      ...flow.invoiceNumbers,
      ...flow.adjustmentLabels,
    ];
    const coversTag = covers.length ? ` (règle ${covers.join(", ")})` : "";
    const refBits = flow.reference ? ` — Réf: ${flow.reference}` : "";
    const partBits =
      typeof flow.fullTransactionAmount === "number" && Math.abs(flow.fullTransactionAmount - flow.transactionAmount) > 0.005
        ? ` — part d'un virement de ${flow.fullTransactionAmount.toLocaleString("fr-FR", { style: "currency", currency: "EUR" })}`
        : "";
    movements.push({
      date: flow.transactionDate,
      label: `Virement ${flow.label}${refBits}${coversTag}${partBits}`,
      type: "credit",
      amount: flow.transactionAmount,
      kind: "payment",
    });
  }

  // Paiements manuels (chèque, espèces, virement non rapproché en banque).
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

  // bankOverpayments est conservé pour rétro-compatibilité mais désormais
  // redondant avec bankFlows (chaque virement est affiché à son montant total,
  // le surplus est implicite dans le solde).
  void bankOverpayments;

  // Trier par date croissante
  movements.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());

  // Solde courant : le cumul calculé fait foi (règle unique A201, partagée
  // avec le décompte PDF). Le solde du fichier importé n'est qu'un contrôle.
  return applyRunningBalance(movements);
}

/** Lots d'import de relevés (une entrée par importBatchId). */
function groupLedgerImports(adjustments: BalanceAdjustment[]) {
  const batches = new Map<string, { batchId: string; importedAt: string; lines: number; totalCents: number; reconciled: number; firstDate: string; lastDate: string }>();
  for (const a of adjustments) {
    if (a.source !== "LEDGER_IMPORT" || !a.importBatchId) continue;
    const batch = batches.get(a.importBatchId) ?? {
      batchId: a.importBatchId,
      importedAt: a.createdAt ?? a.dueDate,
      lines: 0,
      totalCents: 0,
      reconciled: 0,
      firstDate: a.dueDate,
      lastDate: a.dueDate,
    };
    batch.lines += 1;
    batch.totalCents += Math.round(a.amount * 100);
    if (a.isReconciled) batch.reconciled += 1;
    if (a.createdAt && a.createdAt < batch.importedAt) batch.importedAt = a.createdAt;
    if (a.dueDate < batch.firstDate) batch.firstDate = a.dueDate;
    if (a.dueDate > batch.lastDate) batch.lastDate = a.dueDate;
    batches.set(a.importBatchId, batch);
  }
  return [...batches.values()].sort((a, b) => b.importedAt.localeCompare(a.importedAt));
}

function batchAnchor(batchId: string): string {
  return `import-${batchId.slice(0, 24)}`;
}

export function TenantAccount({
  viewer,
  tenantId,
  societyId,
  invoices,
  adjustments,
  bankOverpayments,
  bankFlows,
  manualPayments,
  echoPayments = [],
  excludedPayments = [],
  balance,
  tenantName,
}: TenantAccountProps) {
  const unassigned = creditedUnassigned(bankFlows, bankOverpayments);
  const movements = buildMovements(
    invoices,
    adjustments,
    bankOverpayments,
    bankFlows,
    manualPayments,
  );
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [invoiceSearch, setInvoiceSearch] = useState("");
  const [invoiceFilter, setInvoiceFilter] = useState<InvoiceFilter>("ALL");
  const [validatingInvoiceId, setValidatingInvoiceId] = useState<string | null>(null);
  const [duplicatingInvoiceId, setDuplicatingInvoiceId] = useState<string | null>(null);
  const billingInvoices = invoices
    .filter((invoice) => matchesInvoiceFilter(invoice, invoiceFilter))
    .filter((invoice) => matchesInvoiceSearch(invoice, invoiceSearch))
    .sort((a, b) => new Date(b.issueDate).getTime() - new Date(a.issueDate).getTime());

  // Résumé — inclut les reprises de solde (TenantBalanceAdjustment) à débit
  // et leur paiement éventuel à crédit, pour rester en phase avec le tableau.
  // Totaux en centimes (règle unique `signedBalance`) : facturé − avoirs − paiements = solde.
  const totalFacture = signedBalance([
    ...invoices
      .filter((i) => isInvoiceInBalance(i) && i.invoiceType !== "AVOIR")
      .map((i) => i.totalTTC),
    ...adjustments.filter((a) => a.amount > 0).map((a) => a.amount),
  ]);
  const totalAvoir = signedBalance([
    ...invoices
      .filter((i) => isInvoiceInBalance(i) && i.invoiceType === "AVOIR")
      .map((i) => getCreditNoteAmount(i.totalTTC)),
    ...adjustments.filter((a) => a.amount < 0).map((a) => Math.abs(a.amount)),
  ]);
  // Total paiements = virements réels reçus + paiements manuels + reprises
  // réconciliées (elles sont incluses dans le montant du virement). Les
  // reprises réconciliées apparaissent DÉJÀ dans bankFlows.transactionAmount,
  // donc on ne les recompte pas ici.
  const totalPaiements = signedBalance([
    ...bankFlows.map((f) => f.transactionAmount),
    ...manualPayments.map((p) => p.amount),
  ]);

  // Import de solde précédent
  const [showDebitDialog, setShowDebitDialog] = useState(false);
  const [debitForm, setDebitForm] = useState({
    label: "",
    amount: "",
    dueDate: new Date().toISOString().slice(0, 10),
    notes: "",
  });
  const [showLedgerImportDialog, setShowLedgerImportDialog] = useState(false);
  const [ledgerFileName, setLedgerFileName] = useState("");
  const [ledgerImportLines, setLedgerImportLines] = useState<ParsedLedgerLine[]>([]);
  const [ledgerImportErrors, setLedgerImportErrors] = useState<LedgerRowError[]>([]);
  const [ledgerAnalysis, setLedgerAnalysis] = useState<TenantLedgerImportAnalysis | null>(null);
  const [ledgerAnalysisError, setLedgerAnalysisError] = useState<string | null>(null);
  const [confirmedAmbiguous, setConfirmedAmbiguous] = useState<Set<number>>(new Set());
  const [acceptDuplicates, setAcceptDuplicates] = useState(false);
  const [includeOpeningBalance, setIncludeOpeningBalance] = useState(true);
  const [cancelBatchId, setCancelBatchId] = useState<string | null>(null);
  const ledgerImports = groupLedgerImports(adjustments);
  const balanceGapCount = countBalanceGaps(movements);
  const ambiguousLines = ledgerImportLines.filter((line) => line.ambiguous);
  const unconfirmedAmbiguous = ambiguousLines.filter((line) => !confirmedAmbiguous.has(line.rowNumber)).length;
  const ledgerImportBlocked =
    ledgerImportLines.length === 0
    || ledgerImportErrors.length > 0
    || unconfirmedAmbiguous > 0
    || !ledgerAnalysis
    || Boolean(ledgerAnalysis.existingBatch)
    || (ledgerAnalysis.duplicates.length > 0 && !acceptDuplicates);

  async function handleCreateDebit() {
    if (!debitForm.label || !debitForm.amount) return;
    startTransition(async () => {
      const result = await createTenantBalanceAdjustment(societyId, {
        tenantId,
        label: debitForm.label,
        amount: debitForm.amount,
        dueDate: debitForm.dueDate,
        notes: debitForm.notes || undefined,
      });
      if (result.success) {
        toast.success("Solde précédent importé");
        setShowDebitDialog(false);
        setDebitForm({ label: "", amount: "", dueDate: new Date().toISOString().slice(0, 10), notes: "" });
        router.refresh();
      } else {
        toast.error(result.error ?? "Erreur");
      }
    });
  }

  function resetLedgerImport() {
    setLedgerFileName("");
    setLedgerImportLines([]);
    setLedgerImportErrors([]);
    setLedgerAnalysis(null);
    setLedgerAnalysisError(null);
    setConfirmedAmbiguous(new Set());
    setAcceptDuplicates(false);
    setIncludeOpeningBalance(true);
  }

  function toServerLines(lines: ParsedLedgerLine[], confirmed: Set<number>) {
    return lines.map((line) => ({
      date: line.date,
      label: line.label,
      debit: line.debit,
      credit: line.credit,
      balanceAfter: line.balanceAfter,
      reference: line.reference,
      periodLabel: line.periodLabel,
      periodStart: line.periodStart,
      periodEnd: line.periodEnd,
      confirmAmbiguous: line.ambiguous ? confirmed.has(line.rowNumber) : undefined,
    }));
  }

  async function handleLedgerFile(file: File) {
    resetLedgerImport();
    setLedgerFileName(file.name);

    const text = await file.text();
    const Papa = await import("papaparse");
    const parsed = Papa.parse<Record<string, unknown>>(text, {
      header: true,
      skipEmptyLines: true,
      transformHeader: (header) => header.trim(),
    });

    const { lines, errors } = parseLedgerRows(parsed.data);
    const parseErrors: LedgerRowError[] = parsed.errors.map((error) => ({
      rowNumber: typeof error.row === "number" ? error.row + 2 : 0,
      message: `Ligne ${typeof error.row === "number" ? error.row + 2 : "?"} : ${error.message}`,
    }));
    setLedgerImportLines(lines);
    setLedgerImportErrors([...parseErrors, ...errors]);
    if (lines.length === 0) return;

    // Contrôles serveur avant validation : fichier déjà importé, doublons,
    // écarts de solde, solde d'ouverture.
    const preview = await previewTenantLedgerImport(societyId, {
      tenantId,
      lines: toServerLines(lines, new Set(lines.map((line) => line.rowNumber))),
    });
    if (preview.success && preview.data) setLedgerAnalysis(preview.data);
    else setLedgerAnalysisError(preview.error ?? "Analyse du relevé impossible");
  }

  async function handleImportLedgerStatement() {
    if (ledgerImportBlocked) return;
    startTransition(async () => {
      const result = await importTenantLedgerStatement(societyId, {
        tenantId,
        lines: toServerLines(ledgerImportLines, confirmedAmbiguous),
        acceptDuplicates,
        includeOpeningBalance,
      });
      if (result.success) {
        const gaps = result.data?.balanceGaps ?? 0;
        toast.success(
          `${result.data?.imported ?? ledgerImportLines.length} ligne(s) importée(s)`
          + (gaps > 0 ? ` — ${gaps} écart(s) entre le solde du fichier et le solde calculé` : ""),
        );
        setShowLedgerImportDialog(false);
        resetLedgerImport();
        router.refresh();
      } else {
        toast.error(result.error ?? "Erreur");
      }
    });
  }

  function handleCancelLedgerImport(batchId: string) {
    startTransition(async () => {
      const result = await cancelTenantLedgerImport(societyId, { tenantId, batchId });
      if (result.success) {
        toast.success(`Import annulé : ${result.data?.deleted ?? 0} ligne(s) supprimée(s)`);
        setCancelBatchId(null);
        router.refresh();
      } else {
        toast.error(result.error ?? "Erreur");
      }
    });
  }

  function handleValidateInvoice(invoiceId: string) {
    setValidatingInvoiceId(invoiceId);
    startTransition(async () => {
      const result = await validateInvoice(societyId, invoiceId);
      if (result.success) {
        toast.success(`Facture validée${result.data?.invoiceNumber ? ` : ${result.data.invoiceNumber}` : ""}`);
        router.refresh();
      } else {
        toast.error(result.error ?? "Erreur de validation");
      }
      setValidatingInvoiceId(null);
    });
  }

  function handleDuplicateInvoice(invoiceId: string) {
    setDuplicatingInvoiceId(invoiceId);
    startTransition(async () => {
      const result = await duplicateInvoiceAsDraft(societyId, invoiceId);
      if (result.success) {
        toast.success("Brouillon dupliqué dans le module Facturation");
        router.refresh();
      } else {
        toast.error(result.error ?? "Erreur lors de la duplication");
      }
      setDuplicatingInvoiceId(null);
    });
  }

  // Export CSV du relevé
  function csvBlob() {
    const header = "Date;Libellé;Débit;Crédit;Solde\n";
    const rows = movements.map((m) =>
      [
        formatDate(m.date),
        quotedCsvText(m.label),
        m.type === "debit" ? formatCurrency(m.amount) : "",
        m.type === "credit" ? formatCurrency(m.amount) : "",
        formatCurrency(m.balance),
      ].join(";")
    );
    const csv = "\uFEFF" + header + rows.join("\n");
    return new Blob([csv], { type: "text/csv;charset=utf-8;" });
  }

  const pendingExport = useRef<AbortController | null>(null);
  useEffect(() => {
    const cancel = () => {
      pendingExport.current?.abort();
      pendingExport.current = null;
    };
    document.addEventListener("visibilitychange", cancel);
    window.addEventListener("pagehide", cancel);
    window.addEventListener("pageshow", cancel);
    return () => {
      cancel();
      document.removeEventListener("visibilitychange", cancel);
      window.removeEventListener("pagehide", cancel);
      window.removeEventListener("pageshow", cancel);
    };
  }, [societyId, tenantId, viewer]);

  async function exportStatement(format: "csv" | "pdf") {
    if (pendingExport.current) return;
    const controller = new AbortController();
    pendingExport.current = controller;
    const current = () => !controller.signal.aborted && !document.hidden &&
      readActiveSocietyCookie(document.cookie) === societyId;
    const denied = () => toast.error("Export interrompu. Rouvrez la fiche dans la société active.");
    try {
      if (!current()) return denied();
      let blob: Blob;
      if (format === "pdf") {
        // La requête PDF conserve son cookie initial. Contrôler à nouveau
        // depuis le navigateur avant et après la lecture des octets.
        if (!await canReleaseStatement(societyId, tenantId, viewer, format) || !current()) return denied();
        const response = await fetch(`/api/tenants/${encodeURIComponent(tenantId)}/statement-pdf`, {
          signal: controller.signal, cache: "no-store", redirect: "error",
        });
        if (!current() || !response.ok ||
            response.headers.get("content-type")?.split(";")[0] !== "application/pdf") return denied();
        blob = await response.blob();
        if (!current()) return denied();
      } else {
        blob = csvBlob();
      }
      const allowed = await canReleaseStatement(societyId, tenantId, viewer, format);
      if (!allowed || !current()) return denied();
      // Le compte peut avoir changé dans un autre onglet, à société constante.
      const sameViewer = await confirmStatementViewer(societyId, viewer, format);
      if (!sameViewer || !current()) return denied();
      const url = URL.createObjectURL(blob);
      try {
        const a = document.createElement("a");
        a.href = url;
        const day = new Date().toLocaleDateString("fr-FR").replaceAll("/", "-");
        a.download = `releve-locatif-${tenantName.replace(/\s+/g, "-").toLowerCase()}-${day}.${format}`;
        a.click();
      } finally {
        URL.revokeObjectURL(url);
      }
    } catch {
      if (!controller.signal.aborted) denied();
    } finally {
      if (pendingExport.current === controller) pendingExport.current = null;
    }
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between gap-3">
          <CardTitle className="flex items-center gap-2">
            <Wallet className="h-5 w-5" />
            Suivi financier locataire
          </CardTitle>
        </div>
      </CardHeader>
      <CardContent>
        <Tabs defaultValue="facturation" className="space-y-4">
          <TabsList className="grid w-full grid-cols-2 sm:w-[520px]">
            <TabsTrigger value="facturation" className="gap-2">
              <Receipt className="h-4 w-4" />
              Facturation
            </TabsTrigger>
            <TabsTrigger value="compte" className="gap-2">
              <Wallet className="h-4 w-4" />
              Compte locataire
            </TabsTrigger>
          </TabsList>

          <TabsContent value="facturation" className="mt-0">
            <section id="facturation" className="space-y-3 scroll-mt-24">
              <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                <div>
                  <h3 className="text-sm font-semibold flex items-center gap-2">
                    <Receipt className="h-4 w-4 text-muted-foreground" />
                    Facturation ({invoices.length})
                  </h3>
                  <p className="text-xs text-muted-foreground">
                    Retrouvez et pilotez les pièces de facturation rattachées à ce locataire.
                  </p>
                </div>
                <Button variant="outline" size="sm" asChild>
                  <a href={`/facturation/nouvelle?tenantId=${tenantId}`}>
                    <Plus className="h-4 w-4" />
                    Nouvelle facture
                  </a>
                </Button>
              </div>

              <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
                <Input
                  value={invoiceSearch}
                  onChange={(event) => setInvoiceSearch(event.target.value)}
                  placeholder="Rechercher par numéro, type, période ou montant..."
                  className="xl:max-w-sm"
                />
                <div className="flex flex-wrap gap-2">
                  {INVOICE_FILTERS.map((filter) => (
                    <Button
                      key={filter.value}
                      type="button"
                      variant={invoiceFilter === filter.value ? "default" : "outline"}
                      size="sm"
                      onClick={() => setInvoiceFilter(filter.value)}
                    >
                      {filter.label}
                    </Button>
                  ))}
                </div>
              </div>

              {billingInvoices.length === 0 ? (
                <div className="rounded-md border border-dashed py-8 text-center">
                  <Receipt className="h-8 w-8 text-muted-foreground/40 mx-auto mb-2" />
                  <p className="text-sm text-muted-foreground">Aucune pièce de facturation ne correspond aux filtres</p>
                </div>
              ) : (
                <div className="rounded-md border overflow-auto max-h-[420px]">
                  <Table>
                    <TableHeader className="sticky top-0 bg-background z-10">
                      <TableRow>
                        <TableHead className="w-[105px]">Date</TableHead>
                        <TableHead>N° / brouillon</TableHead>
                        <TableHead>Type</TableHead>
                        <TableHead>Période</TableHead>
                        <TableHead className="text-right">Montant TTC</TableHead>
                        <TableHead>Statut</TableHead>
                        <TableHead className="text-right">Actions</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {billingInvoices.map((invoice) => {
                        const amount = getInvoiceAmount(invoice);
                        const isValidating = validatingInvoiceId === invoice.id;
                        const isDuplicating = duplicatingInvoiceId === invoice.id;
                        const canGeneratePdf = invoice.status !== "BROUILLON";
                        return (
                          <TableRow key={invoice.id}>
                            <TableCell className="text-xs tabular-nums whitespace-nowrap">
                              {formatDate(invoice.issueDate)}
                            </TableCell>
                            <TableCell>
                              <a
                                href={`/facturation/${invoice.id}`}
                                className="text-sm font-medium hover:underline"
                              >
                                {invoice.invoiceNumber ?? "Brouillon"}
                              </a>
                            </TableCell>
                            <TableCell className="text-xs">
                              {INVOICE_TYPE_LABELS[invoice.invoiceType] ?? invoice.invoiceType}
                            </TableCell>
                            <TableCell className="text-xs text-muted-foreground">
                              {formatPeriod(invoice.periodStart, invoice.periodEnd) || "-"}
                            </TableCell>
                            <TableCell className={`text-right text-xs tabular-nums font-medium ${amount < 0 ? "text-success" : ""}`}>
                              {formatCurrency(amount)} €
                            </TableCell>
                            <TableCell>
                              <InvoiceStatusBadge status={invoice.status} className="text-xs" />
                            </TableCell>
                            <TableCell>
                              <div className="flex justify-end gap-1">
                                <Button asChild variant="ghost" size="icon" title="Ouvrir la facture">
                                  <a href={`/facturation/${invoice.id}`}>
                                    <Eye className="h-4 w-4" />
                                    <span className="sr-only">Ouvrir</span>
                                  </a>
                                </Button>
                                {canGeneratePdf && (
                                  <Button asChild variant="ghost" size="icon" title="Télécharger le PDF">
                                    <a href={`/api/invoices/${invoice.id}/pdf`} target="_blank" rel="noreferrer">
                                      <Download className="h-4 w-4" />
                                      <span className="sr-only">PDF</span>
                                    </a>
                                  </Button>
                                )}
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  title="Dupliquer en brouillon"
                                  onClick={() => handleDuplicateInvoice(invoice.id)}
                                  disabled={isPending}
                                >
                                  {isDuplicating ? (
                                    <Loader2 className="h-4 w-4 animate-spin" />
                                  ) : (
                                    <Copy className="h-4 w-4" />
                                  )}
                                  <span className="sr-only">Dupliquer</span>
                                </Button>
                                {invoice.status === "BROUILLON" && (
                                  <Button
                                    variant="outline"
                                    size="sm"
                                    onClick={() => handleValidateInvoice(invoice.id)}
                                    disabled={isPending}
                                  >
                                    {isValidating ? (
                                      <Loader2 className="h-4 w-4 animate-spin" />
                                    ) : (
                                      <CheckCircle2 className="h-4 w-4" />
                                    )}
                                    Valider
                                  </Button>
                                )}
                              </div>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
              )}
            </section>
          </TabsContent>

          <TabsContent value="compte" className="mt-0">
            <section id="compte-locataire" className="space-y-6 scroll-mt-24">
              <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                <div>
                  <h3 className="text-sm font-semibold flex items-center gap-2">
                    <Wallet className="h-4 w-4 text-muted-foreground" />
                    Situation du compte locataire
                  </h3>
                  <p className="text-xs text-muted-foreground">
                    Mouvements facturés, paiements, avoirs et reprises de soldes.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button variant="outline" size="sm" onClick={() => exportStatement("csv")}>
                    <Download className="h-4 w-4" />
                    Relevé CSV
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => exportStatement("pdf")}>
                    <Download className="h-4 w-4" />
                    Décompte PDF
                  </Button>
                  <Dialog
                    open={showLedgerImportDialog}
                    onOpenChange={(open) => {
                      setShowLedgerImportDialog(open);
                      if (!open) resetLedgerImport();
                    }}
                  >
                    <DialogTrigger asChild>
                      <Button variant="outline" size="sm">
                        <Upload className="h-4 w-4" />
                        Importer un relevé
                      </Button>
                    </DialogTrigger>
                    <DialogContent className="max-w-3xl">
                      <DialogHeader>
                        <DialogTitle>Importer un relevé locataire</DialogTitle>
                        <DialogDescription>
                          Importer un export CSV ou TSV d&apos;un ancien logiciel, sans créer de factures.
                        </DialogDescription>
                      </DialogHeader>
                      <div className="space-y-4">
                        <div>
                          <Label>Fichier CSV ou TSV</Label>
                          <Input
                            type="file"
                            accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values"
                            onChange={(e) => {
                              const file = e.target.files?.[0];
                              if (file) void handleLedgerFile(file);
                            }}
                          />
                        </div>
                        {ledgerFileName && (
                          <div className="flex items-center gap-2 text-sm text-muted-foreground">
                            <FileSpreadsheet className="h-4 w-4" />
                            {ledgerFileName}
                          </div>
                        )}
                        {ledgerImportErrors.length > 0 && (
                          <div className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive max-h-[140px] overflow-auto">
                            <p className="font-semibold mb-1">
                              {ledgerImportErrors.length} ligne(s) en erreur : corrigez le fichier avant l&apos;import (aucune ligne illisible n&apos;est lue comme zéro).
                            </p>
                            {ledgerImportErrors.map((error, index) => (
                              <p key={`${error.rowNumber}-${index}`}>{error.message}</p>
                            ))}
                          </div>
                        )}
                        {ledgerAnalysisError && (
                          <div className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive">
                            {ledgerAnalysisError}
                          </div>
                        )}
                        {ledgerAnalysis?.existingBatch && (
                          <div className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive">
                            Ce fichier a déjà été importé pour ce locataire le {formatDate(ledgerAnalysis.existingBatch.importedAt)} ({ledgerAnalysis.existingBatch.lines} ligne(s)).{" "}
                            <a
                              href={`#${batchAnchor(ledgerAnalysis.existingBatch.batchId)}`}
                              className="underline font-medium"
                              onClick={() => setShowLedgerImportDialog(false)}
                            >
                              Voir le lot existant
                            </a>
                            {" "}— annulez-le d&apos;abord pour réimporter le fichier.
                          </div>
                        )}
                        {ledgerAnalysis && ledgerAnalysis.duplicates.length > 0 && !ledgerAnalysis.existingBatch && (
                          <div className="rounded-md border border-warning-border bg-warning-soft p-3 text-xs text-warning space-y-1">
                            <p className="font-semibold">
                              {ledgerAnalysis.duplicates.length} mouvement(s) en double (même date, même montant, même libellé) :
                            </p>
                            {ledgerAnalysis.duplicates.slice(0, 10).map((d) => (
                              <p key={`${d.line}-${d.source}`}>
                                Ligne {d.line} — {formatIsoDayFr(d.date)} — {d.label} — {formatCurrency(d.amountCents / 100)} €
                                {d.source === "COMPTE" ? " (déjà dans le compte)" : " (répété dans le fichier)"}
                              </p>
                            ))}
                            <label className="flex items-center gap-2 pt-1">
                              <input
                                type="checkbox"
                                checked={acceptDuplicates}
                                onChange={(e) => setAcceptDuplicates(e.target.checked)}
                              />
                              Importer quand même ces mouvements
                            </label>
                          </div>
                        )}
                        {ambiguousLines.length > 0 && (
                          <div className="rounded-md border border-warning-border bg-warning-soft p-3 text-xs text-warning space-y-1">
                            <p className="font-semibold">
                              {ambiguousLines.length} ligne(s) portent un débit ET un crédit : montant retenu = débit − crédit. Confirmez chaque ligne.
                            </p>
                            {ambiguousLines.map((line) => (
                              <label key={line.rowNumber} className="flex items-center gap-2">
                                <input
                                  type="checkbox"
                                  checked={confirmedAmbiguous.has(line.rowNumber)}
                                  onChange={(e) => {
                                    const next = new Set(confirmedAmbiguous);
                                    if (e.target.checked) next.add(line.rowNumber);
                                    else next.delete(line.rowNumber);
                                    setConfirmedAmbiguous(next);
                                  }}
                                />
                                Ligne {line.rowNumber} — {line.label} : débit {formatCurrency(line.debit)} €, crédit {formatCurrency(line.credit)} € → {formatCurrency(line.netCents / 100)} €
                              </label>
                            ))}
                          </div>
                        )}
                        {ledgerImportLines.some((line) => line.counterEntry) && (
                          <p className="text-xs text-muted-foreground">
                            Montants négatifs : un débit négatif est une contre-passation qui diminue la dette, un crédit négatif l&apos;augmente.
                          </p>
                        )}
                        {ledgerAnalysis?.openingBalance && (
                          <label className="flex items-center gap-2 text-xs">
                            <input
                              type="checkbox"
                              checked={includeOpeningBalance}
                              onChange={(e) => setIncludeOpeningBalance(e.target.checked)}
                            />
                            Créer la ligne « {openingBalanceLabel(ledgerAnalysis.openingBalance.date)} » de {formatCurrency(ledgerAnalysis.openingBalance.amount)} € (solde d&apos;ouverture du fichier)
                          </label>
                        )}
                        {ledgerAnalysis && ledgerAnalysis.balanceGaps.length > 0 && (
                          <div className="rounded-md border border-warning-border bg-warning-soft p-3 text-xs text-warning space-y-1">
                            <p className="font-semibold">
                              {ledgerAnalysis.balanceGaps.length} écart(s) entre le solde du fichier et le solde calculé — le solde calculé fait foi :
                            </p>
                            {ledgerAnalysis.balanceGaps.slice(0, 5).map((gap) => (
                              <p key={gap.line}>
                                Ligne {gap.line} ({formatIsoDayFr(gap.date)}) : fichier {formatCurrency(gap.fileBalanceCents / 100)} €, calculé {formatCurrency(gap.computedBalanceCents / 100)} €
                              </p>
                            ))}
                          </div>
                        )}
                        {ledgerImportLines.length > 0 && (
                          <div className="rounded-md border overflow-auto max-h-[260px]">
                            <Table>
                              <TableHeader>
                                <TableRow>
                                  <TableHead>Date</TableHead>
                                  <TableHead>Libellé</TableHead>
                                  <TableHead className="text-right">Débit</TableHead>
                                  <TableHead className="text-right">Crédit</TableHead>
                                  <TableHead className="text-right">Solde du fichier</TableHead>
                                </TableRow>
                              </TableHeader>
                              <TableBody>
                                {ledgerImportLines.slice(0, 8).map((line) => (
                                  <TableRow key={line.rowNumber}>
                                    <TableCell className="text-xs">{formatIsoDayFr(line.date)}</TableCell>
                                    <TableCell className="text-xs">
                                      {line.label}
                                      {line.counterEntry && (
                                        <Badge variant="outline" className="ml-2 text-xs">Contre-passation</Badge>
                                      )}
                                    </TableCell>
                                    <TableCell className="text-right text-xs tabular-nums text-destructive">
                                      {line.debit ? `${formatCurrency(line.debit)} €` : ""}
                                    </TableCell>
                                    <TableCell className="text-right text-xs tabular-nums text-success">
                                      {line.credit ? `${formatCurrency(line.credit)} €` : ""}
                                    </TableCell>
                                    <TableCell className="text-right text-xs tabular-nums">
                                      {typeof line.balanceAfter === "number" ? `${formatCurrency(line.balanceAfter)} €` : ""}
                                    </TableCell>
                                  </TableRow>
                                ))}
                              </TableBody>
                            </Table>
                          </div>
                        )}
                        {ledgerImportLines.length > 8 && (
                          <p className="text-xs text-muted-foreground">
                            {ledgerImportLines.length - 8} ligne(s) supplémentaire(s) seront aussi importées.
                          </p>
                        )}
                      </div>
                      <DialogFooter>
                        <Button variant="outline" onClick={() => setShowLedgerImportDialog(false)}>
                          Annuler
                        </Button>
                        <Button onClick={handleImportLedgerStatement} disabled={isPending || ledgerImportBlocked}>
                          {isPending ? "Import..." : `Importer ${ledgerImportLines.length} ligne(s)`}
                        </Button>
                      </DialogFooter>
                    </DialogContent>
                  </Dialog>
                  <Dialog open={showDebitDialog} onOpenChange={setShowDebitDialog}>
                    <DialogTrigger asChild>
                      <Button size="sm">
                        <Plus className="h-4 w-4" />
                        Importer un solde précédent
                      </Button>
                    </DialogTrigger>
                    <DialogContent>
                      <DialogHeader>
                        <DialogTitle>Importer un solde précédent</DialogTitle>
                        <DialogDescription>
                          Reprendre un solde existant sans générer de facture ni de numéro.
                        </DialogDescription>
                      </DialogHeader>
                      <div className="space-y-4">
                        <div>
                          <Label>Libellé</Label>
                          <Input
                            placeholder="Ex: Solde antérieur au démarrage"
                            value={debitForm.label}
                            onChange={(e) => setDebitForm({ ...debitForm, label: e.target.value })}
                          />
                        </div>
                        <div>
                          <Label>Montant TTC du solde (€)</Label>
                          <Input
                            type="text"
                            inputMode="decimal"
                            placeholder="0,00"
                            value={debitForm.amount}
                            onChange={(e) => setDebitForm({ ...debitForm, amount: e.target.value })}
                          />
                        </div>
                        <div>
                          <Label>Date de reprise</Label>
                          <Input
                            type="date"
                            value={debitForm.dueDate}
                            onChange={(e) => setDebitForm({ ...debitForm, dueDate: e.target.value })}
                          />
                        </div>
                        <div>
                          <Label>Notes (optionnel)</Label>
                          <Textarea
                            placeholder="Détail ou contexte..."
                            value={debitForm.notes}
                            onChange={(e) => setDebitForm({ ...debitForm, notes: e.target.value })}
                            rows={2}
                          />
                        </div>
                      </div>
                      <DialogFooter>
                        <Button variant="outline" onClick={() => setShowDebitDialog(false)}>
                          Annuler
                        </Button>
                        <Button onClick={handleCreateDebit} disabled={isPending || !debitForm.label || !debitForm.amount}>
                          {isPending ? "Enregistrement..." : "Enregistrer"}
                        </Button>
                      </DialogFooter>
                    </DialogContent>
                  </Dialog>
                </div>
              </div>
        {echoPayments.length > 0 && (
          <div className="flex items-start gap-2 rounded-md border bg-muted/30 p-3 text-xs text-muted-foreground">
            <TriangleAlert className="h-4 w-4 shrink-0" />
            <div>
              <p>
                {echoPayments.length === 1
                  ? "1 paiement manuel n'est pas compté dans le solde : il porte la même référence qu'un virement compté pour ce locataire, dont il est l'écho, même si ce virement n'apparaît pas dans les virements du compte."
                  : `${echoPayments.length} paiements manuels ne sont pas comptés dans le solde : ils portent la même référence qu'un virement compté pour ce locataire, dont ils sont l'écho, même si ce virement n'apparaît pas dans les virements du compte.`}
              </p>
              <ul className="mt-1 list-disc pl-5">
                {echoPayments.map((p) => (
                  <li key={p.id}>
                    {formatDate(p.paidAt)}, {formatCurrency(p.amount)}, référence {p.reference}
                    {p.invoiceNumber ? `, facture ${p.invoiceNumber}` : ""}
                    {p.echoOf
                      ? ` — écarté par le virement du ${formatDate(p.echoOf.transactionDate)}, référence ${p.echoOf.reference}${
                          p.echoOf.shownInFlows
                            ? ""
                            : " (absent des virements du compte : virement sortant ou part nulle pour ce locataire)"
                        }`
                      : ""}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}

        {excludedPayments.length > 0 && (
          <div className="flex items-start gap-2 rounded-md border bg-muted/30 p-3 text-xs text-muted-foreground">
            <TriangleAlert className="h-4 w-4 shrink-0" />
            <div>
              <p>
                {excludedPayments.length === 1
                  ? "1 règlement est à régulariser : il est rattaché à une facture annulée, en brouillon ou à une quittance, qui n'entrent pas dans le solde, et il n'est compté ni dans le solde ni dans la part d'un virement. Rattachez-le à la bonne facture s'il s'agit d'un argent réellement reçu."
                  : `${excludedPayments.length} règlements sont à régulariser : ils sont rattachés à une facture annulée, en brouillon ou à une quittance, qui n'entrent pas dans le solde, et ils ne sont comptés ni dans le solde ni dans la part d'un virement. Rattachez-les à la bonne facture s'il s'agit d'un argent réellement reçu.`}
              </p>
              <ul className="mt-1 list-disc pl-5">
                {excludedPayments.map((p) => (
                  <li key={p.id}>
                    {formatDate(p.paidAt)}, {formatCurrency(p.amount)}
                    {p.reference ? `, référence ${p.reference}` : ""}
                    {`, ${p.invoiceNumber ? `facture ${p.invoiceNumber}` : "facture sans numéro"} (${BALANCE_EXCLUSION_LABELS[p.reason]})`}
                    {p.bankTransaction
                      ? ` — rapproché du virement de ${formatCurrency(p.bankTransaction.amount)} du ${formatDate(p.bankTransaction.transactionDate)}${
                          p.bankTransaction.reference ? `, référence ${p.bankTransaction.reference}` : ""
                        }`
                      : ""}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}

        {balanceGapCount > 0 && (
          <div className="flex items-start gap-2 rounded-md border border-warning-border bg-warning-soft p-3 text-xs text-warning">
            <TriangleAlert className="h-4 w-4 shrink-0" />
            <p>
              {balanceGapCount} ligne(s) importée(s) indiquent un solde différent du solde calculé (détail sous le libellé). Le solde calculé fait foi sur la fiche, le relevé et le décompte PDF.
            </p>
          </div>
        )}

        {ledgerImports.length > 0 && (
          <div className="rounded-md border">
            <div className="border-b px-3 py-2 text-xs font-semibold">Imports de relevés ({ledgerImports.length})</div>
            <div className="divide-y">
              {ledgerImports.map((batch) => (
                <div
                  key={batch.batchId}
                  id={batchAnchor(batch.batchId)}
                  className="flex flex-col gap-2 px-3 py-2 text-xs sm:flex-row sm:items-center sm:justify-between scroll-mt-24 target:bg-warning-soft"
                >
                  <span>
                    Importé le {formatDate(batch.importedAt)} — {batch.lines} ligne(s) du {formatDate(batch.firstDate)} au {formatDate(batch.lastDate)} — net {formatCurrency(batch.totalCents / 100)} €
                    {batch.reconciled > 0 ? ` — ${batch.reconciled} ligne(s) rapprochée(s)` : ""}
                  </span>
                  <Dialog open={cancelBatchId === batch.batchId} onOpenChange={(open) => setCancelBatchId(open ? batch.batchId : null)}>
                    <DialogTrigger asChild>
                      <Button variant="outline" size="sm" disabled={isPending}>
                        <Trash2 className="h-4 w-4" />
                        Annuler cet import
                      </Button>
                    </DialogTrigger>
                    <DialogContent>
                      <DialogHeader>
                        <DialogTitle>Annuler cet import de relevé ?</DialogTitle>
                        <DialogDescription>
                          Les {batch.lines} ligne(s) de ce lot (net {formatCurrency(batch.totalCents / 100)} €) seront supprimées du compte locataire. L&apos;annulation est journalisée.
                        </DialogDescription>
                      </DialogHeader>
                      <DialogFooter>
                        <Button variant="outline" onClick={() => setCancelBatchId(null)}>
                          Conserver
                        </Button>
                        <Button variant="destructive" onClick={() => handleCancelLedgerImport(batch.batchId)} disabled={isPending}>
                          {isPending ? "Annulation..." : "Annuler l'import"}
                        </Button>
                      </DialogFooter>
                    </DialogContent>
                  </Dialog>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* KPIs */}
        <div className="grid gap-4 sm:grid-cols-4">
          <div className="rounded-lg border p-3 text-center">
            <p className="text-xs text-muted-foreground">Total facturé</p>
            <p className="text-lg font-bold tabular-nums">
              {formatCurrency(totalFacture)} €
            </p>
          </div>
          <div className="rounded-lg border p-3 text-center">
            <p className="text-xs text-muted-foreground">Total avoirs</p>
            <p className="text-lg font-bold tabular-nums text-success">
              {formatCurrency(totalAvoir ? -totalAvoir : 0)} €
            </p>
          </div>
          <div className="rounded-lg border p-3 text-center">
            <p className="text-xs text-muted-foreground">Total paiements</p>
            <p className="text-lg font-bold tabular-nums text-success">
              {formatCurrency(totalPaiements ? -totalPaiements : 0)} €
            </p>
          </div>
          <div className={`rounded-lg border p-3 text-center ${balance > 0 ? "border-destructive/30 bg-destructive/5" : balance < 0 ? "border-success/30 bg-success/5" : ""}`}>
            <p className="text-xs text-muted-foreground">Solde dû</p>
            <p className={`text-lg font-bold tabular-nums ${balance > 0 ? "text-destructive" : balance < 0 ? "text-success" : ""}`}>
              {balance > 0 ? "+" : ""}{formatCurrency(balance)} €
            </p>
          </div>
        </div>

        {unassigned > 0 && (
          <p className="rounded-md bg-warning-soft p-3 text-sm">
            <strong>Crédit locataire à affecter · {formatCurrency(unassigned)} €</strong> — Ce trop-versé est déjà inclus dans les paiements et le solde du compte.
            Vérifiez le rapprochement des factures avant toute relance.
          </p>
        )}
        {/* Tableau des mouvements */}
        {movements.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12">
            <Receipt className="h-10 w-10 text-muted-foreground/40 mb-3" />
            <p className="text-sm text-muted-foreground">Aucun mouvement pour ce locataire</p>
          </div>
        ) : (
          <div className="rounded-md border overflow-auto max-h-[500px]">
            <Table>
              <TableHeader className="sticky top-0 bg-background z-10">
                <TableRow>
                  <TableHead className="w-[100px]">Date</TableHead>
                  <TableHead>Libellé</TableHead>
                  <TableHead className="text-right w-[100px]">Débit</TableHead>
                  <TableHead className="text-right w-[100px]">Crédit</TableHead>
                  <TableHead className="text-right w-[120px]">Solde</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {movements.map((m, i) => (
                  <TableRow key={i} className={m.status === "ANNULEE" ? "opacity-40 line-through" : ""}>
                    <TableCell className="text-xs tabular-nums whitespace-nowrap">
                      {formatDate(m.date)}
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        {m.type === "debit" ? (
                          <ArrowUpCircle className="h-3.5 w-3.5 text-destructive shrink-0" />
                        ) : (
                          <ArrowDownCircle className="h-3.5 w-3.5 text-success shrink-0" />
                        )}
                        {m.kind === "adjustment" && (
                          <Badge
                            variant="outline"
                            className="text-xs shrink-0 border-warning-border bg-warning-soft text-warning"
                          >
                            Reprise
                          </Badge>
                        )}
                        {m.kind === "overpayment" && (
                          <Badge
                            variant="outline"
                            className="text-xs shrink-0 border-info-border bg-info-soft text-info"
                          >
                            Surplus
                          </Badge>
                        )}
                        <span className="text-xs">
                          {m.label}
                          {typeof m.balanceGap === "number" && typeof m.fileBalance === "number" && (
                            <span className="block text-xs text-warning">
                              Solde indiqué par le relevé repris : {formatCurrency(m.fileBalance)} € (écart {formatCurrency(m.balanceGap)} €)
                            </span>
                          )}
                        </span>
                        {m.invoiceNumber && (
                          <a
                            href={`/facturation/${m.invoiceId}`}
                            className="text-xs text-muted-foreground hover:underline shrink-0"
                          >
                            {m.invoiceNumber}
                          </a>
                        )}
                        {m.status && (
                          <InvoiceStatusBadge status={m.status} className="text-xs shrink-0" />
                        )}
                      </div>
                    </TableCell>
                    <TableCell className="text-right text-xs tabular-nums text-destructive font-medium">
                      {m.type === "debit" ? `${formatCurrency(m.amount)} €` : ""}
                    </TableCell>
                    <TableCell className="text-right text-xs tabular-nums text-success font-medium">
                      {m.type === "credit" ? `${formatCurrency(m.amount)} €` : ""}
                    </TableCell>
                    <TableCell className={`text-right text-xs tabular-nums font-semibold ${m.balance > 0 ? "text-destructive" : m.balance < 0 ? "text-success" : ""}`}>
                      {m.balance > 0 ? "+" : ""}{formatCurrency(m.balance)} €
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
            </section>
          </TabsContent>
        </Tabs>
      </CardContent>
    </Card>
  );
}
