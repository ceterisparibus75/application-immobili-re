"use client";

import { Fragment, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  AlertTriangle,
  ArrowRight,
  BellOff,
  Check,
  CheckCheck,
  ChevronRight,
  Clock,
  FileWarning,
  Hourglass,
  Loader2,
  MoreHorizontal,
  Play,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn, formatCurrency, formatDate } from "@/lib/utils";
import {
  createManualRevision,
  recalculateRevision,
  rejectRevision,
  renounceRevision,
  validateRevision,
} from "@/actions/rent-revision";
import { getRevisionInvoiceImpact } from "@/actions/revision-invoice-impact";
import {
  INDEXATION_CATEGORIES,
  INDEXATION_CATEGORY_LABELS,
  type IndexationCategory,
} from "@/lib/indexation-labels";
import {
  isBulkValidatable,
  runSequentialValidation,
  summarizeBulkValidation,
  type BulkValidationResult,
} from "@/lib/revision-bulk-validation";
import type { IndexationRow } from "@/lib/indexation-dashboard";

// ── Présentation des catégories ───────────────────────────────────────────

const CATEGORY_STYLE: Record<IndexationCategory, { icon: typeof Clock; tone: string; badge: string }> = {
  TO_PREPARE: {
    icon: Sparkles,
    tone: "text-primary",
    badge: "border-primary/30 bg-primary/10 text-primary",
  },
  PENDING: {
    icon: Clock,
    tone: "text-blue-600 dark:text-blue-400",
    badge: "border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-800 dark:bg-blue-950/30 dark:text-blue-300",
  },
  AWAITING_INSEE: {
    icon: Hourglass,
    tone: "text-muted-foreground",
    badge: "border-border bg-muted text-muted-foreground",
  },
  BLOCKED: {
    icon: ShieldAlert,
    tone: "text-[var(--color-status-negative)]",
    badge: "border-[var(--color-status-negative)]/30 bg-[var(--color-status-negative)]/10 text-[var(--color-status-negative)]",
  },
  VALIDATED_UNNOTIFIED: {
    icon: BellOff,
    tone: "text-[var(--color-status-caution)]",
    badge: "border-[var(--color-status-caution)]/30 bg-[var(--color-status-caution-bg)] text-[var(--color-status-caution)]",
  },
  INTEGRITY: {
    icon: FileWarning,
    tone: "text-amber-600",
    badge: "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-300",
  },
  CHECK_ERROR: {
    icon: AlertTriangle,
    tone: "text-[var(--color-status-negative)]",
    badge: "border-[var(--color-status-negative)]/30 bg-[var(--color-status-negative)]/10 text-[var(--color-status-negative)]",
  },
};

const SILENT_BLOCKS = new Set(["NOT_DUE", "PENDING_EXISTS"]);

function visibleBlock(row: IndexationRow) {
  return row.blockReason && !SILENT_BLOCKS.has(row.blockReason.code) ? row.blockReason : null;
}

function visibleAlerts(row: IndexationRow) {
  return row.alerts.filter((a) => a.code !== "EFFECT_ON_REQUEST");
}

function hasDetails(row: IndexationRow): boolean {
  return Boolean(
    visibleBlock(row) || visibleAlerts(row).length > 0 || row.integrityIssues.length > 0 || row.checkError || row.pending?.isStale,
  );
}

type DialogState =
  | { type: "generate"; row: IndexationRow }
  | { type: "validate"; row: IndexationRow }
  | { type: "reject"; row: IndexationRow }
  | { type: "renounce"; row: IndexationRow }
  | { type: "bulk" }
  | null;

interface IndexationTrackerProps {
  societyId: string;
  rows: IndexationRow[];
  counts: Record<IndexationCategory, number>;
  canEdit: boolean;
  initialFilter: IndexationCategory | null;
}

function fmtPct(pct: number | null): string {
  if (pct === null) return "";
  return `${pct >= 0 ? "+" : ""}${pct.toFixed(2)} %`;
}

function impactLabel(r: BulkValidationResult): string | null {
  if (!r.impact) return null;
  const parts: string[] = [];
  if (r.impact.recalculable > 0) parts.push(`${r.impact.recalculable} brouillon${r.impact.recalculable > 1 ? "s" : ""} à recalculer`);
  const issued = r.impact.validatedUnsent + r.impact.toRegularize;
  if (issued > 0) parts.push(`${issued} facture${issued > 1 ? "s" : ""} émise${issued > 1 ? "s" : ""} à régulariser`);
  return parts.length > 0 ? parts.join(" · ") : null;
}

export function IndexationTracker({ societyId, rows, counts, canEdit, initialFilter }: IndexationTrackerProps) {
  const router = useRouter();
  const [filter, setFilter] = useState<IndexationCategory | null>(initialFilter);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [dialog, setDialog] = useState<DialogState>(null);
  const [reason, setReason] = useState("");
  const [bulkRunning, setBulkRunning] = useState(false);
  const [bulkProgress, setBulkProgress] = useState<{ done: number; total: number } | null>(null);
  const [bulkResults, setBulkResults] = useState<BulkValidationResult[] | null>(null);

  const visibleRows = useMemo(
    () => (filter ? rows.filter((r) => r.categories.includes(filter)) : rows),
    [rows, filter],
  );
  const validatable = useMemo(() => visibleRows.filter(isBulkValidatable), [visibleRows]);
  const selectedRows = rows.filter((r) => r.pending && selected.has(r.pending.id) && isBulkValidatable(r));

  function toggleFilter(cat: IndexationCategory) {
    setFilter((f) => (f === cat ? null : cat));
  }

  function toggleSelected(revisionId: string, checked: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(revisionId);
      else next.delete(revisionId);
      return next;
    });
  }

  function toggleAllVisible(checked: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const r of validatable) {
        if (!r.pending) continue;
        if (checked) next.add(r.pending.id);
        else next.delete(r.pending.id);
      }
      return next;
    });
  }

  function openDialog(state: DialogState) {
    setReason("");
    setDialog(state);
  }

  async function notifyImpact(revisionId: string, leaseId: string) {
    const impact = await getRevisionInvoiceImpact(societyId, revisionId);
    if (!impact.success || !impact.data) return;
    const drafts = impact.data.recalculable.length;
    const issued = impact.data.validatedUnsent.length + impact.data.toRegularize.length;
    if (drafts + issued === 0) return;
    const parts: string[] = [];
    if (drafts > 0) parts.push(`${drafts} brouillon${drafts > 1 ? "s" : ""} à recalculer`);
    if (issued > 0) parts.push(`${issued} facture${issued > 1 ? "s" : ""} émise${issued > 1 ? "s" : ""} à régulariser`);
    toast.warning(`Facturation impactée : ${parts.join(", ")}`, {
      action: { label: "Fiche bail", onClick: () => router.push(`/baux/${leaseId}`) },
      duration: 10000,
    });
  }

  async function run<T>(key: string, fn: () => Promise<{ success: boolean; data?: T; error?: string }>, success: (data: T | undefined) => string) {
    setBusy(key);
    setDialog(null);
    try {
      const result = await fn();
      if (result.success) {
        toast.success(success(result.data));
        router.refresh();
        return result.data ?? null;
      }
      toast.error(result.error ?? "Opération impossible");
    } catch (err) {
      console.error("[IndexationTracker]", err);
      toast.error("Erreur inattendue, réessayez");
    } finally {
      setBusy(null);
    }
    return null;
  }

  async function confirmGenerate(row: IndexationRow) {
    await run(
      `gen-${row.leaseId}`,
      () => createManualRevision(societyId, { leaseId: row.leaseId, ...(row.referenceQuarter ? { newIndexQuarter: row.referenceQuarter } : {}) }),
      (data) => (data?.autoValidated ? "Échéance enregistrée sans variation de loyer" : "Révision préparée — en attente de validation"),
    );
  }

  async function confirmValidate(row: IndexationRow) {
    if (!row.pending) return;
    const revisionId = row.pending.id;
    const data = await run(
      `val-${revisionId}`,
      () => validateRevision(societyId, revisionId),
      (d) => (d ? `Loyer mis à jour : ${formatCurrency(d.newRentHT)} HT au ${formatDate(d.effectiveDate)}` : "Révision validée"),
    );
    if (data) await notifyImpact(revisionId, row.leaseId);
  }

  async function confirmClose(row: IndexationRow, kind: "reject" | "renounce") {
    if (!row.pending) return;
    const revisionId = row.pending.id;
    const motif = reason.trim() || null;
    await run(
      `${kind}-${revisionId}`,
      () => (kind === "reject" ? rejectRevision(societyId, revisionId, motif) : renounceRevision(societyId, revisionId, motif)),
      () => (kind === "reject" ? "Révision rejetée — l'échéance est marquée comme traitée" : "Renonciation enregistrée"),
    );
  }

  async function doRecalculate(row: IndexationRow) {
    if (!row.pending) return;
    const revisionId = row.pending.id;
    await run(`recalc-${revisionId}`, () => recalculateRevision(societyId, revisionId), () => "Proposition recalculée sur le loyer actuel");
  }

  async function confirmBulk() {
    const items = selectedRows.map((r) => ({ revisionId: (r.pending as NonNullable<IndexationRow["pending"]>).id, leaseId: r.leaseId, tenantName: r.tenantName }));
    if (items.length === 0) return;
    setBulkRunning(true);
    setBulkResults(null);
    setBulkProgress({ done: 0, total: items.length });
    try {
      const results = await runSequentialValidation(items, {
        validate: (id) => validateRevision(societyId, id),
        impact: (id) => getRevisionInvoiceImpact(societyId, id),
        onProgress: (done, total) => setBulkProgress({ done, total }),
      });
      setBulkResults(results);
      const summary = summarizeBulkValidation(results);
      if (summary.succeeded > 0) toast.success(`${summary.succeeded} révision${summary.succeeded > 1 ? "s" : ""} validée${summary.succeeded > 1 ? "s" : ""}`);
      if (summary.failed > 0) toast.error(`${summary.failed} échec${summary.failed > 1 ? "s" : ""} — voir le récapitulatif`);
      setSelected(new Set());
      router.refresh();
    } finally {
      setBulkRunning(false);
    }
  }

  const bulkSummary = bulkResults ? summarizeBulkValidation(bulkResults) : null;
  const allVisibleSelected = validatable.length > 0 && validatable.every((r) => r.pending && selected.has(r.pending.id));

  // ── Rendu d'une ligne ──

  function rentCell(row: IndexationRow) {
    if (row.pending) {
      return (
        <div className="space-y-0.5 tabular-nums">
          <p className="text-xs text-muted-foreground line-through">{formatCurrency(row.pending.previousRentHT)}</p>
          <p className="font-semibold text-primary">{formatCurrency(row.pending.newRentHT)}</p>
        </div>
      );
    }
    return (
      <div className="space-y-0.5 tabular-nums">
        <p className="font-medium">{formatCurrency(row.currentRentHT)}</p>
        {row.estimatedNewRentHT !== null && row.isDue && Math.abs(row.estimatedNewRentHT - row.currentRentHT) > 0.005 && (
          <p className="text-xs text-primary">
            → {formatCurrency(row.estimatedNewRentHT)} <span className="text-muted-foreground">({fmtPct(row.variationPct)})</span>
          </p>
        )}
      </div>
    );
  }

  function scheduleCell(row: IndexationRow) {
    const date = row.pending?.effectiveDate ?? row.effectiveDate;
    return (
      <div className="space-y-1">
        <p className="text-sm tabular-nums">{date ? formatDate(date) : "—"}</p>
        {row.scheduledDate && row.effectiveDate && row.scheduledDate !== row.effectiveDate && !row.pending && (
          <p className="text-[11px] text-muted-foreground">échéance {formatDate(row.scheduledDate)}</p>
        )}
        {row.timeStatus && !row.pending && (
          <Badge variant={row.timeStatus.variant} className="text-[10px]">
            {row.timeStatus.label}
          </Badge>
        )}
      </div>
    );
  }

  function categoryBadges(row: IndexationRow) {
    if (row.categories.length === 0) {
      return <span className="text-xs text-muted-foreground">À jour</span>;
    }
    return (
      <div className="flex flex-wrap gap-1">
        {row.categories.map((c) => {
          const style = CATEGORY_STYLE[c];
          return (
            <span key={c} className={cn("inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-medium", style.badge)}>
              {c === "PENDING" && row.pending?.isStale ? "À recalculer" : INDEXATION_CATEGORY_LABELS[c]}
            </span>
          );
        })}
      </div>
    );
  }

  function rowDetails(row: IndexationRow) {
    const block = visibleBlock(row);
    if (!hasDetails(row)) return null;
    return (
      <div className="space-y-1.5 text-xs">
        {row.pending?.isStale && (
          <p className="flex gap-1.5 text-[var(--color-status-negative)]">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            Le loyer a changé depuis la proposition ({formatCurrency(row.pending.previousRentHT)} → {formatCurrency(row.currentRentHT)}) : recalculez-la avant validation.
          </p>
        )}
        {block && (
          <p className={cn("flex gap-1.5", block.code === "INDEX_NOT_PUBLISHED" || block.code === "NO_CHANGE" ? "text-muted-foreground" : "text-[var(--color-status-negative)]")}>
            {block.code === "INDEX_NOT_PUBLISHED" ? <Hourglass className="mt-0.5 h-3.5 w-3.5 shrink-0" /> : <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
            <span>
              <span className="font-medium">Motif : </span>
              {block.message}
            </span>
          </p>
        )}
        {visibleAlerts(row).map((a) => (
            <p key={a.code} className="flex gap-1.5 text-amber-700 dark:text-amber-400">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              {a.message}
            </p>
          ))}
        {row.integrityIssues.length > 0 && (
          <div className="flex gap-1.5 text-amber-700 dark:text-amber-400">
            <FileWarning className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <ul className="space-y-0.5">
              {row.integrityIssues.map((issue, i) => (
                <li key={`${issue.code}-${i}`}>{issue.message}</li>
              ))}
            </ul>
          </div>
        )}
        {row.checkError && (
          <p className="flex gap-1.5 text-[var(--color-status-negative)]">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>
              <span className="font-medium">
                Dernier contrôle{row.lastRevisionCheckAt ? ` du ${formatDate(row.lastRevisionCheckAt)}` : ""} :{" "}
              </span>
              {row.checkError.replace(/^[A-Z_]+:\s*/, "")}
            </span>
          </p>
        )}
      </div>
    );
  }

  function rowActions(row: IndexationRow, compact = false) {
    const pending = row.pending;
    const isBusy = busy !== null && (busy.endsWith(row.leaseId) || (pending !== null && busy.endsWith(pending.id)));
    const fiche = (
      <Button variant="ghost" size="sm" asChild className="h-8 px-2">
        <Link href={`/baux/${row.leaseId}`} aria-label={`Fiche bail ${row.tenantName}`}>
          <ChevronRight className="h-4 w-4" />
        </Link>
      </Button>
    );
    if (!canEdit) return fiche;
    if (isBusy) {
      return <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-label="Traitement en cours" />;
    }
    return (
      <div className={cn("flex items-center gap-1", compact ? "flex-wrap" : "justify-end")}>
        {row.canGenerate && (
          <Button size="sm" className="h-8 gap-1" onClick={() => openDialog({ type: "generate", row })}>
            <Play className="h-3.5 w-3.5" />
            {row.blockReason?.code === "NO_CHANGE" ? "Enregistrer" : "Générer"}
          </Button>
        )}
        {pending && !pending.isStale && (
          <Button size="sm" className="h-8 gap-1" onClick={() => openDialog({ type: "validate", row })}>
            <Check className="h-3.5 w-3.5" />
            Valider
          </Button>
        )}
        {pending?.isStale && (
          <Button size="sm" variant="outline" className="h-8 gap-1" onClick={() => doRecalculate(row)}>
            <RefreshCw className="h-3.5 w-3.5" />
            Recalculer
          </Button>
        )}
        {row.categories.includes("VALIDATED_UNNOTIFIED") && (
          <Button size="sm" variant="outline" className="h-8 gap-1" asChild>
            <Link href={`/baux/${row.leaseId}`}>
              <BellOff className="h-3.5 w-3.5" />
              Notifier
            </Link>
          </Button>
        )}
        {pending ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="sm" className="h-8 px-2" aria-label="Autres actions">
                <MoreHorizontal className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => openDialog({ type: "reject", row })}>
                <X className="mr-2 h-4 w-4" />
                Rejeter…
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => openDialog({ type: "renounce", row })}>
                <BellOff className="mr-2 h-4 w-4" />
                Renoncer…
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem asChild>
                <Link href={`/baux/${row.leaseId}`}>
                  <ArrowRight className="mr-2 h-4 w-4" />
                  Fiche bail
                </Link>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          fiche
        )}
      </div>
    );
  }

  function selectBox(row: IndexationRow) {
    if (!canEdit || !row.pending || !isBulkValidatable(row)) return null;
    const id = row.pending.id;
    return (
      <Checkbox
        checked={selected.has(id)}
        onCheckedChange={(v) => toggleSelected(id, v === true)}
        aria-label={`Sélectionner la révision de ${row.tenantName}`}
      />
    );
  }

  // ── Rendu ──

  const dialogRow = dialog && dialog.type !== "bulk" ? dialog.row : null;

  return (
    <div className="space-y-4">
      {/* Compteurs */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-7">
        {INDEXATION_CATEGORIES.map((cat) => {
          const style = CATEGORY_STYLE[cat];
          const Icon = style.icon;
          const active = filter === cat;
          const count = counts[cat];
          return (
            <button
              key={cat}
              type="button"
              onClick={() => toggleFilter(cat)}
              aria-pressed={active}
              className={cn(
                "flex flex-col items-start gap-1 rounded-lg border bg-card p-3 text-left transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                active && "border-primary ring-1 ring-primary",
                count === 0 && !active && "opacity-60",
              )}
            >
              <span className="flex w-full items-center justify-between gap-2">
                <span className={cn("text-2xl font-bold tabular-nums", count > 0 ? style.tone : "text-muted-foreground")}>{count}</span>
                <Icon className={cn("h-4 w-4 shrink-0", style.tone)} />
              </span>
              <span className="text-xs leading-tight text-muted-foreground">{INDEXATION_CATEGORY_LABELS[cat]}</span>
            </button>
          );
        })}
      </div>

      {/* Barre de filtre / sélection */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm text-muted-foreground">
          {filter ? (
            <>
              {visibleRows.length} bail{visibleRows.length > 1 ? "x" : ""} · {INDEXATION_CATEGORY_LABELS[filter]}{" "}
              <button type="button" className="ml-1 font-medium text-primary hover:underline" onClick={() => setFilter(null)}>
                Tout afficher ({rows.length})
              </button>
            </>
          ) : (
            <>
              {rows.length} {rows.length > 1 ? "baux indexés" : "bail indexé"}
            </>
          )}
        </p>
        {canEdit && validatable.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={allVisibleSelected} onCheckedChange={(v) => toggleAllVisible(v === true)} aria-label="Sélectionner toutes les propositions" />
              Tout sélectionner ({validatable.length})
            </label>
            <Button
              size="sm"
              className="gap-1.5"
              disabled={selectedRows.length === 0 || bulkRunning}
              onClick={() => {
                setBulkResults(null);
                setBulkProgress(null);
                setDialog({ type: "bulk" });
              }}
            >
              <CheckCheck className="h-4 w-4" />
              Valider la sélection ({selectedRows.length})
            </Button>
          </div>
        )}
      </div>

      {visibleRows.length === 0 ? (
        <p className="rounded-lg border border-dashed py-8 text-center text-sm text-muted-foreground">Aucun bail dans cette catégorie.</p>
      ) : (
        <>
          {/* Tableau ≥ 640px */}
          <div className="hidden overflow-x-auto sm:block">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-xs text-muted-foreground">
                  <th className="w-8 pb-2.5" />
                  <th className="pb-2.5 text-left font-medium">Locataire / Lot</th>
                  <th className="pb-2.5 text-right font-medium">Loyer HT</th>
                  <th className="pb-2.5 pl-4 text-left font-medium">Effet</th>
                  <th className="hidden pb-2.5 text-left font-medium lg:table-cell">Indice</th>
                  <th className="pb-2.5 text-left font-medium">Suivi</th>
                  <th className="pb-2.5 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                {visibleRows.map((row) => rowFragment(row))}
              </tbody>
            </table>
          </div>

          {/* Cartes < 640px */}
          <ul className="space-y-3 sm:hidden">
            {visibleRows.map((row) => (
              <li key={row.leaseId} className="space-y-3 rounded-lg border p-3">
                <div className="flex items-start gap-3">
                  {selectBox(row)}
                  <div className="min-w-0 flex-1">
                    <p className="font-medium leading-tight">{row.tenantName}</p>
                    <p className="text-xs text-muted-foreground">{row.lotLabel}</p>
                    <div className="mt-1 flex flex-wrap gap-1">
                      <Badge variant="outline" className="text-[10px]">
                        {row.indexType}
                      </Badge>
                      <Badge variant="secondary" className="text-[10px]">
                        {row.regimeLabel}
                      </Badge>
                    </div>
                  </div>
                  {rentCell(row)}
                </div>
                <div className="flex items-start justify-between gap-3">
                  {scheduleCell(row)}
                  <div className="text-right text-xs text-muted-foreground">
                    {row.referenceLabel ? <p>Indice {row.referenceLabel}</p> : row.baseIndexLabel ? <p>Base {row.baseIndexLabel}</p> : null}
                  </div>
                </div>
                {categoryBadges(row)}
                {rowDetails(row)}
                {rowActions(row, true)}
              </li>
            ))}
          </ul>
        </>
      )}

      {/* Dialogues */}
      <Dialog open={dialog !== null} onOpenChange={(open) => !open && !bulkRunning && setDialog(null)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
          {dialog?.type === "generate" && dialogRow && (
            <>
              <DialogHeader>
                <DialogTitle>{dialogRow.blockReason?.code === "NO_CHANGE" ? "Enregistrer l'échéance" : "Préparer la révision"}</DialogTitle>
                <DialogDescription>
                  {dialogRow.tenantName} — {dialogRow.lotLabel}
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-3 text-sm">
                <div className="grid grid-cols-2 gap-3 rounded-lg bg-muted/50 p-3">
                  <div>
                    <p className="text-xs text-muted-foreground">Loyer actuel HT</p>
                    <p className="font-semibold tabular-nums">{formatCurrency(dialogRow.currentRentHT)}</p>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">Loyer calculé HT</p>
                    <p className="font-semibold tabular-nums text-primary">
                      {dialogRow.estimatedNewRentHT !== null ? formatCurrency(dialogRow.estimatedNewRentHT) : "—"}{" "}
                      <span className="text-xs font-normal text-muted-foreground">{fmtPct(dialogRow.variationPct)}</span>
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">Échéance</p>
                    <p className="tabular-nums">{dialogRow.scheduledDate ? formatDate(dialogRow.scheduledDate) : "—"}</p>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">Effet proposé</p>
                    <p className="tabular-nums">{dialogRow.effectiveDate ? formatDate(dialogRow.effectiveDate) : "—"}</p>
                  </div>
                </div>
                {dialogRow.formula && <p className="break-words font-mono text-xs text-muted-foreground">{dialogRow.formula}</p>}
                {dialogRow.alerts.map((a) => (
                  <p key={a.code} className="flex gap-1.5 text-xs text-amber-700 dark:text-amber-400">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    {a.message}
                  </p>
                ))}
                <p className="text-xs text-muted-foreground">
                  Le montant est recalculé par le serveur au moment de la création. Le loyer du bail ne change qu&apos;après validation.
                </p>
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => setDialog(null)}>
                  Annuler
                </Button>
                <Button onClick={() => confirmGenerate(dialogRow)}>
                  {dialogRow.blockReason?.code === "NO_CHANGE" ? "Enregistrer" : "Générer la proposition"}
                </Button>
              </DialogFooter>
            </>
          )}

          {dialog?.type === "validate" && dialogRow?.pending && (
            <>
              <DialogHeader>
                <DialogTitle>Valider la révision</DialogTitle>
                <DialogDescription>
                  {dialogRow.tenantName} — {dialogRow.lotLabel}
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-3 text-sm">
                <div className="flex items-center justify-center gap-3 rounded-lg bg-muted/50 p-3 tabular-nums">
                  <span>{formatCurrency(dialogRow.pending.previousRentHT)}</span>
                  <ArrowRight className="h-4 w-4 text-muted-foreground" />
                  <span className="font-semibold text-primary">{formatCurrency(dialogRow.pending.newRentHT)}</span>
                </div>
                <p>
                  Effet au <strong>{formatDate(dialogRow.pending.effectiveDate)}</strong>
                  {dialogRow.regime === "LOI_1989" || dialogRow.regime === "REVISION_TRIENNALE"
                    ? " au plus tôt — jamais avant la demande au locataire (date de notification ou, à défaut, de validation)."
                    : "."}
                </p>
                {dialogRow.pending.formula && <p className="break-words font-mono text-xs text-muted-foreground">{dialogRow.pending.formula}</p>}
                <p className="text-xs text-muted-foreground">Le loyer du bail est mis à jour immédiatement. Les brouillons de facture impactés vous seront signalés.</p>
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => setDialog(null)}>
                  Annuler
                </Button>
                <Button onClick={() => confirmValidate(dialogRow)}>Valider</Button>
              </DialogFooter>
            </>
          )}

          {(dialog?.type === "reject" || dialog?.type === "renounce") && dialogRow?.pending && (
            <>
              <DialogHeader>
                <DialogTitle>{dialog.type === "reject" ? "Rejeter la révision" : "Renoncer à la révision"}</DialogTitle>
                <DialogDescription>
                  {dialogRow.tenantName} — {formatCurrency(dialogRow.pending.previousRentHT)} → {formatCurrency(dialogRow.pending.newRentHT)}
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-2">
                <p className="text-sm text-muted-foreground">
                  {dialog.type === "reject"
                    ? "La proposition est conservée avec le motif et l'échéance est considérée comme traitée : elle ne sera pas reproposée."
                    : "La renonciation du bailleur est enregistrée (ex. habitation non réclamée dans l'année) et l'échéance est considérée comme traitée."}
                </p>
                <Label htmlFor="revision-reason">Motif</Label>
                <Textarea
                  id="revision-reason"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  maxLength={1000}
                  rows={3}
                  placeholder={dialog.type === "reject" ? "Ex. indice erroné, geste commercial…" : "Ex. révision non réclamée dans le délai d'un an"}
                />
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => setDialog(null)}>
                  Annuler
                </Button>
                <Button variant="destructive" onClick={() => confirmClose(dialogRow, dialog.type === "reject" ? "reject" : "renounce")}>
                  {dialog.type === "reject" ? "Rejeter" : "Renoncer"}
                </Button>
              </DialogFooter>
            </>
          )}

          {dialog?.type === "bulk" && (
            <>
              <DialogHeader>
                <DialogTitle>Validation en masse</DialogTitle>
                <DialogDescription>
                  {bulkResults
                    ? "Récapitulatif de la validation"
                    : `${selectedRows.length} révision${selectedRows.length > 1 ? "s" : ""} validée${selectedRows.length > 1 ? "s" : ""} une par une ; chaque loyer est contrôlé par le serveur.`}
                </DialogDescription>
              </DialogHeader>

              {!bulkResults && (
                <ul className="max-h-64 divide-y overflow-y-auto rounded-lg border text-sm">
                  {selectedRows.map((r) => (
                    <li key={r.leaseId} className="flex items-center justify-between gap-3 px-3 py-2">
                      <span className="min-w-0 truncate">{r.tenantName}</span>
                      <span className="shrink-0 tabular-nums text-xs">
                        {formatCurrency(r.pending?.previousRentHT ?? 0)} → <strong>{formatCurrency(r.pending?.newRentHT ?? 0)}</strong>
                      </span>
                    </li>
                  ))}
                </ul>
              )}

              {bulkRunning && bulkProgress && (
                <p className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Validation {bulkProgress.done}/{bulkProgress.total}…
                </p>
              )}

              {bulkResults && bulkSummary && (
                <div className="space-y-3 text-sm">
                  <div className="grid grid-cols-2 gap-2">
                    <div className="rounded-lg bg-[var(--color-status-positive)]/10 p-3">
                      <p className="text-2xl font-bold tabular-nums text-[var(--color-status-positive)]">{bulkSummary.succeeded}</p>
                      <p className="text-xs text-muted-foreground">validée{bulkSummary.succeeded > 1 ? "s" : ""}</p>
                    </div>
                    <div className="rounded-lg bg-[var(--color-status-negative)]/10 p-3">
                      <p className="text-2xl font-bold tabular-nums text-[var(--color-status-negative)]">{bulkSummary.failed}</p>
                      <p className="text-xs text-muted-foreground">échec{bulkSummary.failed > 1 ? "s" : ""}</p>
                    </div>
                  </div>
                  {(bulkSummary.drafts > 0 || bulkSummary.issuedInvoices > 0) && (
                    <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-300">
                      Facturation impactée sur {bulkSummary.leasesWithImpact.length} bail{bulkSummary.leasesWithImpact.length > 1 ? "x" : ""} :{" "}
                      {bulkSummary.drafts} brouillon{bulkSummary.drafts > 1 ? "s" : ""} à recalculer
                      {bulkSummary.issuedInvoices > 0 ? `, ${bulkSummary.issuedInvoices} facture${bulkSummary.issuedInvoices > 1 ? "s" : ""} émise${bulkSummary.issuedInvoices > 1 ? "s" : ""} à régulariser` : ""}. Ouvrez la fiche bail pour traiter.
                    </p>
                  )}
                  <ul className="max-h-64 divide-y overflow-y-auto rounded-lg border">
                    {bulkResults.map((r) => (
                      <li key={r.revisionId} className="space-y-0.5 px-3 py-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="flex min-w-0 items-center gap-1.5">
                            {r.ok ? (
                              <Check className="h-4 w-4 shrink-0 text-[var(--color-status-positive)]" />
                            ) : (
                              <X className="h-4 w-4 shrink-0 text-[var(--color-status-negative)]" />
                            )}
                            <span className="truncate">{r.tenantName}</span>
                          </span>
                          <Link href={`/baux/${r.leaseId}`} className="shrink-0 text-xs text-primary hover:underline">
                            Fiche bail
                          </Link>
                        </div>
                        {r.ok ? (
                          <p className="pl-6 text-xs text-muted-foreground">
                            {r.newRentHT !== null ? formatCurrency(r.newRentHT) : ""} HT
                            {r.effectiveDate ? ` au ${formatDate(r.effectiveDate)}` : ""}
                            {impactLabel(r) ? ` · ${impactLabel(r)}` : ""}
                          </p>
                        ) : (
                          <p className="pl-6 text-xs text-[var(--color-status-negative)]">{r.error}</p>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <DialogFooter>
                {bulkResults ? (
                  <Button onClick={() => setDialog(null)}>Fermer</Button>
                ) : (
                  <>
                    <Button variant="outline" disabled={bulkRunning} onClick={() => setDialog(null)}>
                      Annuler
                    </Button>
                    <Button disabled={bulkRunning || selectedRows.length === 0} onClick={confirmBulk} className="gap-1.5">
                      {bulkRunning ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCheck className="h-4 w-4" />}
                      Valider {selectedRows.length} révision{selectedRows.length > 1 ? "s" : ""}
                    </Button>
                  </>
                )}
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );

  function rowFragment(row: IndexationRow) {
    const details = hasDetails(row) ? rowDetails(row) : null;
    const highlight = row.pending
      ? "bg-blue-50/40 dark:bg-blue-950/10"
      : row.categories.includes("BLOCKED") || row.categories.includes("CHECK_ERROR")
        ? "bg-red-50/30 dark:bg-red-950/10"
        : row.categories.includes("TO_PREPARE")
          ? "bg-primary/5"
          : "";
    return (
      <Fragment key={row.leaseId}>
        <tr className={cn("border-t align-top", highlight)}>
          <td className="py-3 pl-2">
            {selectBox(row)}
          </td>
          <td className="py-3 pr-3">
            <p className="font-medium leading-tight">{row.tenantName}</p>
            <p className="mt-0.5 text-xs leading-tight text-muted-foreground">{row.lotLabel}</p>
            <div className="mt-1 flex flex-wrap gap-1">
              <Badge variant="outline" className="text-[10px]">
                {row.indexType}
              </Badge>
              <Badge variant="secondary" className="text-[10px]" title={row.regimeIsExplicit ? "Régime défini sur le bail" : "Régime déduit du type de bail"}>
                {row.regimeLabel}
                {row.regimeIsExplicit ? "" : " *"}
              </Badge>
            </div>
          </td>
          <td className="py-3 text-right">
            {rentCell(row)}
          </td>
          <td className="py-3 pl-4">
            {scheduleCell(row)}
          </td>
          <td className="hidden py-3 text-xs text-muted-foreground lg:table-cell">
            {row.referenceLabel ? <p>{row.referenceLabel}</p> : null}
            {row.baseIndexLabel ? <p>Base {row.baseIndexLabel}</p> : null}
          </td>
          <td className="py-3 pr-3">
            {categoryBadges(row)}
          </td>
          <td className="py-3 pr-2 text-right">
            {rowActions(row)}
          </td>
        </tr>
        {details && (
          <tr className={highlight}>
            <td />
            <td colSpan={6} className="pb-3 pr-3">
              {details}
            </td>
          </tr>
        )}
      </Fragment>
    );
  }
}
