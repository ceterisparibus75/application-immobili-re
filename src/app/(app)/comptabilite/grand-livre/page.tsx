"use client";

import { useState, useTransition, useEffect } from "react";
import { useSociety } from "@/providers/society-provider";
import { getGrandLivre, getFiscalYears, getAccounts } from "@/actions/accounting";
import type { GrandLivreRow, FiscalYearRow, AccountRow } from "@/actions/accounting";
import { formatCurrency } from "@/lib/utils";
import { formatAccountingDate } from "@/lib/accounting-dates";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { BookOpen, Download, FileText, Filter, Link2, TrendingDown, TrendingUp, Upload } from "lucide-react";
import Link from "next/link";
import { toast } from "sonner";
import {
  fetchAllGrandLivreRows,
  grandLivreExportFilename,
  grandLivreRowsToAccountingText,
  grandLivreRowsToDelimited,
  type GrandLivreExportPayload,
  type GrandLivreExportRow,
} from "@/lib/grand-livre-export";
import {
  ACCOUNTING_JOURNAL_LABELS,
  CANONICAL_ACCOUNTING_JOURNAL_TYPES,
  isAccountingJournalType,
} from "@/lib/accounting-journals";
import { EntryStatusBadge } from "@/components/ui/status-badge";

const JOURNAL_OPTIONS = CANONICAL_ACCOUNTING_JOURNAL_TYPES.map((value) => ({
  value,
  label: value + " - " + ACCOUNTING_JOURNAL_LABELS[value],
}));

function getJournalLabel(journalType: string): string {
  return isAccountingJournalType(journalType) ? ACCOUNTING_JOURNAL_LABELS[journalType] : journalType;
}

const PAGE_SIZE = 100;

export default function GrandLivrePage() {
  const { activeSociety } = useSociety();
  const [isPending, startTransition] = useTransition();
  const [rows, setRows] = useState<GrandLivreRow[]>([]);
  const [fiscalYears, setFiscalYears] = useState<FiscalYearRow[]>([]);
  const [accounts, setAccounts] = useState<AccountRow[]>([]);
  const [isExportingPdf, setIsExportingPdf] = useState(false);
  const [isExporting, setIsExporting] = useState(false);

  // Pagination serveur
  const [page, setPage] = useState<number>(1);
  const [total, setTotal] = useState<number>(0);

  // Filters
  const [fiscalYearId, setFiscalYearId] = useState<string>("all");
  const [accountId, setAccountId] = useState<string>("all");
  const [journalType, setJournalType] = useState<string>("all");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [letteringStatus, setLetteringStatus] = useState<"all" | "lettered" | "unlettered">("all");
  const [letteringCode, setLetteringCode] = useState("");

  useEffect(() => {
    if (!activeSociety?.id) return;
    const id = activeSociety.id;
    getFiscalYears(id).then(r => { if (r.success && r.data) setFiscalYears(r.data); });
    getAccounts(id).then(r => { if (r.success && r.data) setAccounts(r.data); });
  }, [activeSociety?.id]);

  function load(nextPage: number = page) {
    if (!activeSociety?.id) return;
    startTransition(async () => {
      const res = await getGrandLivre(activeSociety.id, {
        accountId: accountId === "all" ? undefined : accountId,
        fiscalYearId: fiscalYearId === "all" ? undefined : fiscalYearId,
        journalType: journalType === "all" ? undefined : journalType,
        dateFrom: dateFrom || undefined,
        dateTo: dateTo || undefined,
        letteringStatus,
        letteringCode: letteringCode || undefined,
        page: nextPage,
        pageSize: PAGE_SIZE,
      });
      if (res.success && res.data) {
        setRows(res.data.data);
        setTotal(res.data.total);
        setPage(res.data.page);
      } else {
        toast.error(res.error ?? "Erreur");
      }
    });
  }

  function handleFilterApply() {
    setPage(1);
    load(1);
  }

  // Les exports parcourent toutes les pages du serveur (plafonné à 1 000 lignes
  // par appel) et s'arrêtent en erreur s'il manque une ligne : jamais
  // d'export tronqué en silence.
  async function fetchAllRows(): Promise<GrandLivreRow[] | null> {
    if (!activeSociety?.id) return null;
    const societyId = activeSociety.id;
    try {
      return await fetchAllGrandLivreRows(async (pageNumber, pageSize) => {
        const res = await getGrandLivre(societyId, {
          accountId: accountId === "all" ? undefined : accountId,
          fiscalYearId: fiscalYearId === "all" ? undefined : fiscalYearId,
          journalType: journalType === "all" ? undefined : journalType,
          dateFrom: dateFrom || undefined,
          dateTo: dateTo || undefined,
          letteringStatus,
          letteringCode: letteringCode || undefined,
          page: pageNumber,
          pageSize,
        });
        if (!res.success || !res.data) {
          throw new Error(res.error ?? "Erreur lors de la récupération complète");
        }
        return res.data;
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Erreur lors de la récupération complète");
      return null;
    }
  }

  function toExportRows(source: GrandLivreRow[]): GrandLivreExportRow[] {
    return source.map((row) => ({
      id: row.id,
      accountCode: row.accountCode,
      accountLabel: row.accountLabel,
      date: row.date instanceof Date ? row.date.toISOString() : row.date,
      piece: row.piece,
      journalType: row.journalType,
      label: row.label,
      debit: row.debit,
      credit: row.credit,
      solde: row.solde,
      lettrage: row.lettrage,
      status: row.status,
    }));
  }

  function getPeriodLabel(): string {
    const selectedFiscalYear = fiscalYears.find((fy) => fy.id === fiscalYearId);
    if (selectedFiscalYear) {
      return `Du ${formatAccountingDate(selectedFiscalYear.startDate)} au ${formatAccountingDate(selectedFiscalYear.endDate)}`;
    }
    if (dateFrom || dateTo) {
      return `Du ${dateFrom ? formatAccountingDate(new Date(dateFrom)) : "début"} au ${dateTo ? formatAccountingDate(new Date(dateTo)) : "fin"}`;
    }
    return "Toutes périodes";
  }

  async function downloadTextExport(extension: "csv" | "txt", separator: "," | ";" | "\t") {
    if (rows.length === 0) {
      toast.error("Aucune ligne à exporter");
      return;
    }
    setIsExporting(true);
    try {
      // L'export télécharge TOUTES les lignes, pas seulement la page affichée.
      const allRows = await fetchAllRows();
      if (!allRows || allRows.length === 0) {
        toast.error("Aucune ligne à exporter");
        return;
      }
      const exportRows = toExportRows(allRows);
      const content = extension === "txt"
        ? grandLivreRowsToAccountingText(exportRows)
        : grandLivreRowsToDelimited(exportRows, separator);
      const mime = extension === "csv" ? "text/csv;charset=utf-8" : "text/plain;charset=utf-8";
      const blob = new Blob([content], { type: mime });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = grandLivreExportFilename(extension);
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } finally {
      setIsExporting(false);
    }
  }

  async function exportPdf() {
    if (rows.length === 0) {
      toast.error("Aucune ligne à exporter");
      return;
    }
    setIsExportingPdf(true);
    try {
      // Idem : le PDF reflète l'ensemble du Grand Livre filtré, pas la page.
      const allRows = await fetchAllRows();
      if (!allRows || allRows.length === 0) {
        toast.error("Aucune ligne à exporter");
        return;
      }
      const payload: GrandLivreExportPayload = {
        societyName: activeSociety?.name ?? "MyGestia",
        periodLabel: getPeriodLabel(),
        rows: toExportRows(allRows),
      };
      const response = await fetch("/api/comptabilite/grand-livre/pdf", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new Error(data?.error?.message ?? "Erreur lors de l'export PDF");
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = grandLivreExportFilename("pdf");
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Erreur lors de l'export PDF");
    } finally {
      setIsExportingPdf(false);
    }
  }

  const totalDebit = rows.reduce((s, r) => s + r.debit, 0);
  const totalCredit = rows.reduce((s, r) => s + r.credit, 0);

  // Group by account
  const byAccount = rows.reduce<Record<string, GrandLivreRow[]>>((acc, r) => {
    const key = r.accountCode;
    if (!acc[key]) acc[key] = [];
    acc[key].push(r);
    return acc;
  }, {});

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <BookOpen className="h-6 w-6 text-primary" />
          <h1 className="text-2xl font-semibold">Grand Livre</h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={rows.length === 0 || isExporting}
            onClick={() => downloadTextExport("csv", ";")}
          >
            <Download className="h-4 w-4" />
            {isExporting ? "..." : "CSV"}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={rows.length === 0 || isExporting}
            onClick={() => downloadTextExport("txt", "\t")}
          >
            <FileText className="h-4 w-4" />
            {isExporting ? "..." : "TXT"}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={rows.length === 0 || isExportingPdf}
            onClick={exportPdf}
          >
            <FileText className="h-4 w-4" />
            {isExportingPdf ? "PDF..." : "PDF"}
          </Button>
          <Button variant="outline" size="sm" asChild>
            <Link href="/comptabilite/grand-livre/importer">
              <Upload className="h-4 w-4" />
              Importer
            </Link>
          </Button>
        </div>
      </div>

      {/* Filtres */}
      <Card>
        <CardHeader><CardTitle className="text-sm font-medium flex items-center gap-2"><Filter className="h-4 w-4" />Filtres</CardTitle></CardHeader>
        <CardContent>
          <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
            <select value={fiscalYearId} onChange={e => setFiscalYearId(e.target.value)} className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm">
              <option value="all">Tous les exercices</option>
              {fiscalYears.map(fy => <option key={fy.id} value={fy.id}>{fy.year}</option>)}
            </select>
            <select value={accountId} onChange={e => setAccountId(e.target.value)} className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm">
              <option value="all">Tous les comptes</option>
              {accounts.map(a => <option key={a.id} value={a.id}>{a.code} — {a.label}</option>)}
            </select>
            <select value={journalType} onChange={e => setJournalType(e.target.value)} className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm">
              <option value="all">Tous les journaux</option>
              {JOURNAL_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
            <Input type="date" value={dateFrom} onChange={e => setDateFrom(e.target.value)} placeholder="Du" />
            <Input type="date" value={dateTo} onChange={e => setDateTo(e.target.value)} placeholder="Au" />
            <select value={letteringStatus} onChange={e => setLetteringStatus(e.target.value as "all" | "lettered" | "unlettered")} className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm">
              <option value="all">Tous lettrages</option>
              <option value="lettered">Lettrées uniquement</option>
              <option value="unlettered">Non lettrées uniquement</option>
            </select>
          </div>
          <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <Input
              value={letteringCode}
              onChange={e => setLetteringCode(e.target.value.toUpperCase())}
              placeholder="Code de lettrage, ex. AB"
              className="max-w-xs font-mono"
            />
            <Button onClick={handleFilterApply} disabled={isPending}>{isPending ? "Chargement..." : "Afficher"}</Button>
          </div>
        </CardContent>
      </Card>

      {/* Totaux */}
      {rows.length > 0 && (
        <div className="grid grid-cols-2 gap-4">
          <Card>
            <CardContent className="pt-4 flex items-center gap-3">
              <TrendingUp className="h-8 w-8 text-success" />
              <div>
                <div className="text-xs text-muted-foreground">Total Débit (page)</div>
                <div className="text-xl font-bold text-success">{formatCurrency(totalDebit)}</div>
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-4 flex items-center gap-3">
              <TrendingDown className="h-8 w-8 text-danger" />
              <div>
                <div className="text-xs text-muted-foreground">Total Crédit (page)</div>
                <div className="text-xl font-bold text-danger">{formatCurrency(totalCredit)}</div>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Pagination serveur */}
      {total > 0 && (() => {
        const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
        const first = (page - 1) * PAGE_SIZE + 1;
        const last = Math.min(page * PAGE_SIZE, total);
        return (
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div className="text-sm text-muted-foreground">
              Lignes {first.toLocaleString("fr-FR")}–{last.toLocaleString("fr-FR")} sur{" "}
              {total.toLocaleString("fr-FR")} (page {page} / {pageCount})
              {pageCount > 1 && (
                <span className="ml-2 text-xs">
                  — Le solde cumulé tient compte des pages précédentes.
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={isPending || page <= 1}
                onClick={() => load(page - 1)}
              >
                Précédent
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={isPending || page >= pageCount}
                onClick={() => load(page + 1)}
              >
                Suivant
              </Button>
            </div>
          </div>
        );
      })()}

      {/* Table par compte */}
      {Object.entries(byAccount).map(([code, lines]) => {
        const accLabel = lines[0]?.accountLabel ?? "";
        const lastSolde = lines[lines.length - 1]?.solde ?? 0;
        const accountIdForLettering = lines[0]?.accountId;
        // Exclure les comptes de résultat (classes 6 et 7) qui ne se lettrent pas.
        // Garder les classes 1, 2, 3, 4, 5.
        const canOpenLettering =
          !code.startsWith("6") && !code.startsWith("7") && Boolean(accountIdForLettering);
        return (
          <Card key={code}>
            <CardHeader className="py-3">
              <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
                <CardTitle className="text-sm flex min-w-0 items-center gap-3">
                  <span className="font-mono font-bold">{code}</span>
                  <span className="truncate font-normal text-muted-foreground">{accLabel}</span>
                </CardTitle>
                <div className="flex flex-wrap items-center gap-2">
                  <span className={lastSolde >= 0 ? "text-success" : "text-danger"}>
                    Solde : {formatCurrency(lastSolde)}
                  </span>
                  {canOpenLettering && accountIdForLettering && (
                    <Button variant="outline" size="sm" asChild>
                      <Link href={`/comptabilite/lettrage?accountId=${encodeURIComponent(accountIdForLettering)}`}>
                        <Link2 className="h-4 w-4" />
                        Lettrer
                      </Link>
                    </Button>
                  )}
                </div>
              </div>
            </CardHeader>
            <CardContent className="p-0">
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-24">Date</TableHead>
                      <TableHead className="w-20">Pièce</TableHead>
                      <TableHead className="w-16">Journal</TableHead>
                      <TableHead>Libellé</TableHead>
                      <TableHead className="text-right w-28">Débit</TableHead>
                      <TableHead className="text-right w-28">Crédit</TableHead>
                      <TableHead className="text-right w-28">Solde</TableHead>
                      <TableHead className="w-16">Let.</TableHead>
                      <TableHead className="w-20">Statut</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {lines.map(l => (
                      <TableRow key={l.id}>
                        <TableCell className="font-mono text-xs">{formatAccountingDate(l.date)}</TableCell>
                        <TableCell className="font-mono text-xs">{l.piece ?? "—"}</TableCell>
                        <TableCell><Badge variant="outline" className="text-xs">{getJournalLabel(l.journalType)}</Badge></TableCell>
                        <TableCell className="text-sm">{l.label}</TableCell>
                        <TableCell className="text-right font-mono text-sm text-success">{l.debit > 0 ? formatCurrency(l.debit) : ""}</TableCell>
                        <TableCell className="text-right font-mono text-sm text-danger">{l.credit > 0 ? formatCurrency(l.credit) : ""}</TableCell>
                        <TableCell className={"text-right font-mono text-sm font-semibold " + (l.solde >= 0 ? "text-success" : "text-danger")}>{formatCurrency(l.solde)}</TableCell>
                        <TableCell className="font-mono text-xs text-muted-foreground">{l.lettrage ?? ""}</TableCell>
                        <TableCell><EntryStatusBadge status={l.status} className="text-xs" /></TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>
        );
      })}

      {rows.length === 0 && !isPending && (
        <Card>
          <CardContent className="py-12 text-center text-muted-foreground">
            Sélectionnez des filtres et cliquez sur Afficher
          </CardContent>
        </Card>
      )}
    </div>
  );
}
