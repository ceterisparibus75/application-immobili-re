"use client";

import { useEffect, useState, useTransition, useRef } from "react";
import { useSociety } from "@/providers/society-provider";
import { bulkImportJournalEntries } from "@/actions/accounting";
import type {
  ImportJournalEntryInput,
  SkippedImportJournalEntry,
} from "@/actions/accounting";
import type { ParsedEntry } from "@/lib/grand-livre-parse";
import { formatCurrency, formatDate } from "@/lib/utils";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Upload,
  FileSpreadsheet,
  FileText,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  ArrowLeft,
  ChevronDown,
  ChevronRight,
} from "lucide-react";
import Link from "next/link";
import { toast } from "sonner";
import { ACCOUNTING_JOURNAL_LABELS, isAccountingJournalType } from "@/lib/accounting-journals";
import { collectiveAccountOptions, isAuxiliaryAccountCode, suggestCollectiveAccount } from "@/lib/accounting-collective";
import { CollectiveAccountSelect } from "../../_components/collective-account-select";

/** Comptes auxiliaires des écritures absents du plan (code → libellé). */
function missingAuxiliaryAccounts(
  entries: ParsedEntry[],
  planCodes: ReadonlySet<string>
): Map<string, string> {
  const result = new Map<string, string>();
  for (const entry of entries) {
    for (const line of entry.lines) {
      const code = line.accountCode.trim();
      if (!code || planCodes.has(code) || !isAuxiliaryAccountCode(code) || result.has(code)) continue;
      result.set(code, line.accountLabel || code);
    }
  }
  return result;
}

function getJournalLabel(journalType: string): string {
  return isAccountingJournalType(journalType) ? ACCOUNTING_JOURNAL_LABELS[journalType] : journalType;
}

export default function ImportGrandLivrePage() {
  const { activeSociety } = useSociety();
  const [isParsing, startParsing] = useTransition();
  const [isImporting, startImporting] = useTransition();
  const [isDragging, setIsDragging] = useState(false);
  const [entries, setEntries] = useState<ParsedEntry[]>([]);
  const [source, setSource] = useState<string>("");
  const [selectedFilename, setSelectedFilename] = useState<string>("");
  const [parseError, setParseError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [result, setResult] = useState<{
    imported: number;
    skipped: number;
    errors: string[];
    skippedDetails: SkippedImportJournalEntry[];
  } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  // Compte collectif des comptes auxiliaires créés par l'import (décision du
  // 16/12/2026, audit A390) : proposé (411 locataires, 401 fournisseurs),
  // modifiable, transmis à l'import.
  const [planAccounts, setPlanAccounts] = useState<Array<{ code: string; label: string }>>([]);
  const [collectives, setCollectives] = useState<Record<string, string>>({});

  useEffect(() => {
    fetch("/api/comptabilite/accounts")
      .then((r) => r.json())
      .then((data) => setPlanAccounts(Array.isArray(data) ? data : []))
      .catch(() => setPlanAccounts([]));
  }, []);

  function parseFile(file: File) {
    const ext = file.name.toLowerCase();
    const allowed = [".txt", ".csv", ".xlsx", ".xls", ".ods"];
    if (!allowed.some((e) => ext.endsWith(e))) {
      toast.error(
        "Format non supporté. Utilisez un Grand Livre (.txt, .csv) ou Excel (.xlsx, .xls)."
      );
      return;
    }
    startParsing(async () => {
      try {
        setSelectedFilename(file.name);
        setParseError(null);
        setResult(null);
        const fd = new FormData();
        fd.append("file", file);
        const res = await fetch("/api/comptabilite/import-grand-livre", {
          method: "POST",
          body: fd,
        });
        const data = await res.json();
        if (!res.ok || data.error) {
          const message = data.error?.message ?? "Erreur d'analyse du fichier";
          setParseError(message);
          toast.error(message);
          return;
        }
        setEntries(data.entries);
        setSource(data.source);
        const planCodes = new Set(planAccounts.map((a) => a.code.trim()));
        const knownCodes = [...planCodes];
        setCollectives(
          Object.fromEntries(
            [...missingAuxiliaryAccounts(data.entries, planCodes)].map(([code, label]) => [
              code,
              suggestCollectiveAccount(code, label, knownCodes) ?? "",
            ])
          )
        );
        const allIdx = new Set<number>(
          data.entries.map((_: ParsedEntry, i: number) => i)
        );
        setSelected(allIdx);
        setExpanded(new Set());
        toast.success(data.total + " écriture(s) détectée(s)");
      } catch {
        const message =
          "Impossible d'analyser ce fichier. Vérifiez le format ou réessayez.";
        setParseError(message);
        toast.error(message);
      }
    });
  }

  function handleDrop(e: React.DragEvent) {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files[0];
    if (file) parseFile(file);
  }

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (file) parseFile(file);
    e.target.value = "";
  }

  function toggleSelect(idx: number) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  }

  function toggleAll() {
    if (selected.size === entries.length) setSelected(new Set());
    else setSelected(new Set(entries.map((_, i) => i)));
  }

  function toggleExpand(idx: number) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  }

  function doImport() {
    if (!activeSociety?.id) return;
    const toImport: ImportJournalEntryInput[] = entries
      .filter((_, i) => selected.has(i))
      .map((e) => ({
        journalType: e.journalCode,
        entryDate: e.entryDate,
        piece: e.piece,
        label: e.label || e.piece,
        lines: e.lines.map((l) => ({
          accountCode: l.accountCode,
          accountLabel: l.accountLabel,
          label: e.label || l.accountLabel,
          debit: l.debit,
          credit: l.credit,
        })),
      }));
    if (!toImport.length) {
      toast.error("Aucune écriture sélectionnée");
      return;
    }
    startImporting(async () => {
      const res = await bulkImportJournalEntries(activeSociety.id, toImport, {
        allowUnbalancedEntries: source === "grand_livre",
        createMissingAccounts: source === "grand_livre",
        collectiveAccounts: source === "grand_livre" ? collectives : undefined,
      });
      if (res.success && res.data) {
        setResult(res.data);
        toast.success(res.data.imported + " écriture(s) importée(s)");
      } else {
        toast.error(res.error ?? "Erreur d'import");
      }
    });
  }

  const auxiliaryToCreate =
    source === "grand_livre"
      ? [
          ...missingAuxiliaryAccounts(
            entries.filter((_, i) => selected.has(i)),
            new Set(planAccounts.map((a) => a.code.trim()))
          ),
        ]
      : [];
  const collectiveOptions = collectiveAccountOptions([
    ...planAccounts,
    ...entries.flatMap((e) => e.lines.map((l) => ({ code: l.accountCode, label: l.accountLabel }))),
  ]);

  const balancedCount = entries.filter((e) => e.isBalanced).length;
  const unbalancedCount = entries.length - balancedCount;

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <Button aria-label="Retour" variant="ghost" size="icon" asChild>
          <Link href="/comptabilite/grand-livre">
            <ArrowLeft className="h-4 w-4" />
          </Link>
        </Button>
        <div>
          <h1 className="text-2xl font-bold tracking-tight">
            Importer un grand livre
          </h1>
          <p className="text-muted-foreground text-sm">
            Export Grand Livre (.txt, .csv) ou Excel (.xlsx, .xls)
          </p>
        </div>
      </div>

      <Card className="border-warning/40 bg-warning/10">
        <CardContent className="flex items-start gap-3 py-4 text-sm">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
          <p className="text-muted-foreground">
            Les données importées sont reprises telles que fournies dans le
            fichier. MyGestia ne garantit pas leur exactitude, leur
            exhaustivité ni leur conformité comptable ou fiscale ; leur
            vérification relève de l&apos;utilisateur, notamment via les travaux de
            lettrage, de révision et de clôture.
          </p>
        </CardContent>
      </Card>

      {entries.length === 0 && (
        <Card
          className={["border-2 border-dashed transition-colors cursor-pointer", isDragging ? "border-primary bg-primary/5" : "border-muted-foreground/25 hover:border-primary/50"].join(" ")}
          role="button"
          tabIndex={0}
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDrop}
          onClick={() => fileRef.current?.click()}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              fileRef.current?.click();
            }
          }}
        >
          <CardContent className="flex flex-col items-center justify-center py-16 gap-4">
            <input
              ref={fileRef}
              type="file"
              accept=".txt,.csv,.xlsx,.xls,.ods"
              className="hidden"
              onChange={handleFileChange}
            />
            {isParsing ? (
              <Loader2 className="h-12 w-12 animate-spin text-primary" />
            ) : (
              <Upload className="h-12 w-12 text-muted-foreground" />
            )}
            <div className="text-center">
              <p className="font-medium">
                {isParsing ? "Analyse en cours..." : "Glissez votre fichier ici"}
              </p>
              <p className="text-sm text-muted-foreground mt-1">
                {selectedFilename ? selectedFilename : "ou cliquez pour choisir un fichier"}
              </p>
            </div>
            <div className="flex gap-3 mt-2">
              <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <FileText className="h-4 w-4" /> Grand Livre (.txt, .csv)
              </div>
              <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <FileSpreadsheet className="h-4 w-4" /> Excel (.xlsx, .xls)
              </div>
            </div>
            <p className="text-xs text-muted-foreground mt-2 max-w-md text-center">
              Formats acceptés : export grand-livre comptable texte/CSV ou Excel.
            </p>
            {parseError && (
              <div className="mt-3 flex max-w-xl items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{parseError}</span>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {result && (
        <Card
          className={result.imported > 0 ? "border-success" : "border-warning"}
        >
          <CardContent className="flex items-center gap-4 py-4">
            <CheckCircle2 className="h-6 w-6 text-success shrink-0" />
            <div className="flex-1">
              <p className="font-medium">
                {result.imported} écriture(s) importée(s), {result.skipped}{" "}
                ignorée(s)
              </p>
              {result.errors.length > 0 && (
                <ul className="text-xs text-destructive mt-1 space-y-0.5">
                  {result.errors.slice(0, 5).map((e, i) => (
                    <li key={i}>- {e}</li>
                  ))}
                  {result.errors.length > 5 && (
                    <li>... et {result.errors.length - 5} autre(s)</li>
                  )}
                </ul>
              )}
              {result.skippedDetails.length > 0 && (
                <div className="mt-3 rounded-md border border-border/80">
                  <div className="border-b border-border/80 px-3 py-2 text-xs font-medium text-muted-foreground">
                    Écritures ignorées
                  </div>
                  <div className="max-h-64 overflow-auto">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Date</TableHead>
                          <TableHead>Journal</TableHead>
                          <TableHead>Pièce</TableHead>
                          <TableHead>Libellé</TableHead>
                          <TableHead>Raison</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {result.skippedDetails.map((item, index) => (
                          <TableRow key={`${item.journalType}-${item.entryDate}-${item.piece ?? item.label}-${index}`}>
                            <TableCell className="whitespace-nowrap">
                              {formatDate(item.entryDate)}
                            </TableCell>
                            <TableCell>{getJournalLabel(item.journalType)}</TableCell>
                            <TableCell className="font-mono text-xs">
                              {item.piece ?? "-"}
                            </TableCell>
                            <TableCell className="max-w-[420px] truncate">
                              {item.label}
                            </TableCell>
                            <TableCell className="text-muted-foreground">
                              {item.reason}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                </div>
              )}
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setEntries([]);
                setResult(null);
              }}
            >
              Nouvel import
            </Button>
          </CardContent>
        </Card>
      )}

      {auxiliaryToCreate.length > 0 && !result && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Comptes auxiliaires à rattacher</CardTitle>
            <p className="text-sm text-muted-foreground">
              Ces comptes seront créés par l&apos;import. Leur compte collectif leur donne leur classe dans le bilan
              de gestion ; la proposition reste modifiable, et un compte « Non rattaché » pourra l&apos;être plus tard
              depuis le plan comptable.
            </p>
          </CardHeader>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-32">Compte</TableHead>
                  <TableHead>Libellé</TableHead>
                  <TableHead className="w-64">Compte collectif</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {auxiliaryToCreate.map(([code, label]) => (
                  <TableRow key={code}>
                    <TableCell className="font-mono text-sm">{code}</TableCell>
                    <TableCell className="text-sm">{label}</TableCell>
                    <TableCell>
                      <CollectiveAccountSelect
                        ariaLabel={`Compte collectif de ${code}`}
                        value={collectives[code] ?? ""}
                        options={collectiveOptions}
                        onChange={(value) => setCollectives((prev) => ({ ...prev, [code]: value }))}
                      />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      {entries.length > 0 && !result && (
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between">
              <CardTitle className="text-base">
                {entries.length} écriture(s) — {balancedCount} équilibrée(s)
                {source === "grand_livre" && (
                  <Badge variant="secondary" className="ml-2">
                    Grand Livre
                  </Badge>
                )}
                {source === "excel" && (
                  <Badge variant="secondary" className="ml-2">
                    Excel
                  </Badge>
                )}
              </CardTitle>
              <div className="flex items-center gap-2">
                {unbalancedCount > 0 && (
                  <Badge
                    variant="destructive"
                    className="flex items-center gap-1"
                  >
                    <AlertTriangle className="h-3 w-3" />
                    {unbalancedCount} déséquilibrée(s)
                  </Badge>
                )}
                <Badge variant="outline">{selected.size} sélectionnée(s)</Badge>
              </div>
            </div>
          </CardHeader>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-10">
                    <Checkbox
                      checked={selected.size === entries.length}
                      onCheckedChange={toggleAll}
                    />
                  </TableHead>
                  <TableHead className="w-8"></TableHead>
                  <TableHead>Date</TableHead>
                  <TableHead>Journal</TableHead>
                  <TableHead>Pièce</TableHead>
                  <TableHead>Libellé</TableHead>
                  <TableHead>Lignes</TableHead>
                  <TableHead className="text-right">Débit</TableHead>
                  <TableHead className="text-right">Crédit</TableHead>
                  <TableHead className="w-10"></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {entries.map((entry, idx) => (
                  <>
                    <TableRow
                      key={idx}
                      className={!entry.isBalanced ? "bg-destructive/5" : ""}
                    >
                      <TableCell>
                        <Checkbox
                          checked={selected.has(idx)}
                          onCheckedChange={() => toggleSelect(idx)}
                        />
                      </TableCell>
                      <TableCell>
                        <button
                          onClick={() => toggleExpand(idx)}
                          className="text-muted-foreground hover:text-foreground"
                        >
                          {expanded.has(idx) ? (
                            <ChevronDown className="h-4 w-4" />
                          ) : (
                            <ChevronRight className="h-4 w-4" />
                          )}
                        </button>
                      </TableCell>
                      <TableCell className="text-sm">
                        {entry.entryDate
                          ? formatDate(new Date(entry.entryDate))
                          : "—"}
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className="text-xs">
                          {getJournalLabel(entry.journalCode)}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-sm font-mono">
                        {entry.piece}
                      </TableCell>
                      <TableCell
                        className="text-sm max-w-48 truncate"
                        title={entry.label}
                      >
                        {entry.label}
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground">
                        {entry.lines.length} ligne(s)
                      </TableCell>
                      <TableCell className="text-right text-sm text-success">
                        {formatCurrency(entry.totalDebit)}
                      </TableCell>
                      <TableCell className="text-right text-sm text-danger">
                        {formatCurrency(entry.totalCredit)}
                      </TableCell>
                      <TableCell>
                        {!entry.isBalanced && (
                          <AlertTriangle
                            className="h-4 w-4 text-destructive"
                          />
                        )}
                      </TableCell>
                    </TableRow>
                    {expanded.has(idx) &&
                      entry.lines.map((line, li) => (
                        <TableRow
                          key={idx + "-" + li}
                          className="bg-muted/30"
                        >
                          <TableCell colSpan={2} />
                          <TableCell />
                          <TableCell />
                          <TableCell className="text-xs font-mono text-muted-foreground">
                            {line.accountCode}
                          </TableCell>
                          <TableCell
                            className="text-xs text-muted-foreground"
                            colSpan={2}
                          >
                            {line.accountLabel}
                          </TableCell>
                          <TableCell className="text-right text-xs text-success">
                            {line.debit > 0 ? formatCurrency(line.debit) : ""}
                          </TableCell>
                          <TableCell className="text-right text-xs text-danger">
                            {line.credit > 0 ? formatCurrency(line.credit) : ""}
                          </TableCell>
                          <TableCell />
                        </TableRow>
                      ))}
                  </>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      {entries.length > 0 && !result && (
        <div className="flex items-center justify-between">
          <Button
            variant="outline"
            onClick={() => {
              setEntries([]);
              setSelected(new Set());
            }}
          >
            Changer de fichier
          </Button>
          <Button onClick={doImport} disabled={isImporting || selected.size === 0}>
            {isImporting ? (
              <>
                <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                Import en cours...
              </>
            ) : (
              "Importer le grand livre (" + selected.size + ")"
            )}
          </Button>
        </div>
      )}
    </div>
  );
}
