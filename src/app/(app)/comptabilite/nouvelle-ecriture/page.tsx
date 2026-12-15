"use client";

import { useState, useTransition, useEffect } from "react";
import { useRouter } from "next/navigation";
import { useSociety } from "@/providers/society-provider";
import { createJournalEntry, getAccountingDocumentOptions, getAccounts, getFiscalYears, getFrequentAccountsForJournal } from "@/actions/accounting";
import type { AccountingDocumentOption, AccountRow, FiscalYearRow, FrequentAccountRow } from "@/actions/accounting";
import { formatCurrency } from "@/lib/utils";
import { calculateJournalEntryTotals, getBalancingPatch } from "@/lib/accounting-entry-utils";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableFooter } from "@/components/ui/table";
import { Plus, Trash2, AlertTriangle, CheckCircle2, PenLine, Scale } from "lucide-react";
import { toast } from "sonner";
import { ACCOUNTING_JOURNAL_LABELS, CANONICAL_ACCOUNTING_JOURNAL_TYPES } from "@/lib/accounting-journals";
import {
  JOURNAL_ENTRY_TEMPLATES,
  getJournalEntryTemplate,
  roundToCents,
  type JournalEntryTemplate,
} from "@/lib/journal-entry-templates";
import Link from "next/link";
import { checkNumberFields, numberOr, type NumberFieldRule } from "@/lib/number-input";
import { useScrollToError } from "@/hooks/use-scroll-to-error";

const JOURNALS = CANONICAL_ACCOUNTING_JOURNAL_TYPES.map((value) => ({
  value,
  label: value + " - " + ACCOUNTING_JOURNAL_LABELS[value],
}));

type Line = { id: string; accountId: string; label: string; debit: string; credit: string };

function newLine(): Line {
  return { id: Math.random().toString(36).slice(2), accountId: "", label: "", debit: "", credit: "" };
}

export default function NouvelleEcriturePage() {
  const { activeSociety } = useSociety();
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  const [accounts, setAccounts] = useState<AccountRow[]>([]);
  const [frequentAccounts, setFrequentAccounts] = useState<FrequentAccountRow[]>([]);
  const [fiscalYears, setFiscalYears] = useState<FiscalYearRow[]>([]);
  const [documents, setDocuments] = useState<AccountingDocumentOption[]>([]);
  const [journal, setJournal] = useState("OD");
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [piece, setPiece] = useState("");
  const [label, setLabel] = useState("");
  const [fiscalYearId, setFiscalYearId] = useState("none");
  const [documentId, setDocumentId] = useState("none");
  const [lines, setLines] = useState<Line[]>([newLine(), newLine()]);
  const [templateId, setTemplateId] = useState<string>("none");
  const [ttcAmount, setTtcAmount] = useState<string>("");
  const [missingTemplateCodes, setMissingTemplateCodes] = useState<string[]>([]);
  // Erreur de saisie d'un montant (champ fautif : aria-invalid).
  const [error, setError] = useState("");
  const [errorField, setErrorField] = useState<string | null>(null);
  const errorRef = useScrollToError(error);

  useEffect(() => {
    if (!activeSociety?.id) return;
    getAccounts(activeSociety.id).then(r => { if (r.success && r.data) setAccounts(r.data); });
    getFiscalYears(activeSociety.id).then(r => {
      if (r.success && r.data) {
        setFiscalYears(r.data);
        const current = r.data.find(fy => !fy.isClosed);
        if (current) setFiscalYearId(current.id);
      }
    });
    getAccountingDocumentOptions(activeSociety.id).then(r => { if (r.success && r.data) setDocuments(r.data); });
  }, [activeSociety?.id]);

  useEffect(() => {
    if (!activeSociety?.id) return;
    getFrequentAccountsForJournal(activeSociety.id, journal).then((result) => {
      if (result.success && result.data) setFrequentAccounts(result.data);
    });
  }, [activeSociety?.id, journal]);

  // Montants saisis en texte (virgule, espaces) : convertis pour l'aperçu des totaux.
  const totals = calculateJournalEntryTotals(
    lines.map((l) => ({ debit: numberOr(l.debit, 0), credit: numberOr(l.credit, 0) })),
  );
  const { totalDebit, totalCredit, isBalanced } = totals;
  const diff = totals.difference;

  function setLine(id: string, field: keyof Line, value: string) {
    setLines(ls => ls.map(l => l.id === id ? { ...l, [field]: value } : l));
  }

  function removeLine(id: string) {
    if (lines.length <= 2) return;
    setLines(ls => ls.filter(l => l.id !== id));
  }

  /**
   * Construit la liste des lignes à partir d'un template + montant TTC.
   * Si un code PCG référencé par le template n'existe pas dans la société,
   * on le signale (warning UI) et on crée tout de même la ligne avec un
   * accountId vide — l'utilisateur devra choisir manuellement un compte
   * ou créer le compte manquant via /comptabilite/plan-comptable.
   */
  function buildLinesFromTemplate(template: JournalEntryTemplate, ttc: number): { lines: Line[]; missing: string[] } {
    const missing: string[] = [];
    const builtLines: Line[] = template.lines.map((templateLine) => {
      const account = accounts.find((a) => a.code === templateLine.accountCode);
      if (!account && !missing.includes(templateLine.accountCode)) {
        missing.push(templateLine.accountCode);
      }
      const debit = ttc > 0 && templateLine.debitRatio > 0 ? roundToCents(ttc * templateLine.debitRatio) : 0;
      const credit = ttc > 0 && templateLine.creditRatio > 0 ? roundToCents(ttc * templateLine.creditRatio) : 0;
      return {
        id: Math.random().toString(36).slice(2),
        accountId: account?.id ?? "",
        label: templateLine.label,
        debit: debit > 0 ? debit.toFixed(2) : "",
        credit: credit > 0 ? credit.toFixed(2) : "",
      };
    });
    return { lines: builtLines, missing };
  }

  function handleTemplateChange(nextTemplateId: string) {
    setTemplateId(nextTemplateId);
    if (nextTemplateId === "none") {
      setMissingTemplateCodes([]);
      return;
    }
    const template = getJournalEntryTemplate(nextTemplateId);
    if (!template) return;
    setJournal(template.journalType);
    const ttc = numberOr(ttcAmount, 0);
    const { lines: nextLines, missing } = buildLinesFromTemplate(template, ttc);
    setLines(nextLines);
    setMissingTemplateCodes(missing);
  }

  function handleTtcChange(value: string) {
    setTtcAmount(value);
    const template = getJournalEntryTemplate(templateId);
    if (!template) return;
    const ttc = numberOr(value, 0);
    const { lines: nextLines, missing } = buildLinesFromTemplate(template, ttc);
    setLines(nextLines);
    setMissingTemplateCodes(missing);
  }

  function handleBalance() {
    const patch = getBalancingPatch(lines);
    if (!patch) return;

    setLines((current) => {
      const target =
        [...current].reverse().find((line) => line.accountId && !line.debit && !line.credit) ??
        [...current].reverse().find((line) => line.accountId) ??
        current[current.length - 1];
      if (!target) return [...current, { ...newLine(), ...patch }];
      return current.map((line) => line.id === target.id ? { ...line, ...patch } : line);
    });
  }

  function handleSubmit() {
    if (!activeSociety?.id) return;
    setError("");
    setErrorField(null);
    // Montants contrôlés à l'envoi : un montant illisible est signalé sur son champ.
    const amountRules: NumberFieldRule[] = lines.flatMap((l, i) => [
      { id: `debit-${l.id}`, label: `Débit de la ligne ${i + 1}`, value: l.debit, min: 0 },
      { id: `credit-${l.id}`, label: `Crédit de la ligne ${i + 1}`, value: l.credit, min: 0 },
    ]);
    const amountError = checkNumberFields(amountRules);
    if (amountError) {
      setError(amountError.message);
      setErrorField(amountError.id);
      return;
    }
    if (!label.trim()) { toast.error("Le libellé est obligatoire"); return; }
    if (!isBalanced) { toast.error("L’écriture doit être équilibrée"); return; }
    const validLines = lines.filter(l => l.accountId && (numberOr(l.debit, 0) > 0 || numberOr(l.credit, 0) > 0));
    if (validLines.length < 2) { toast.error("Au minimum 2 lignes avec compte et montant"); return; }

    startTransition(async () => {
      const res = await createJournalEntry(activeSociety.id, {
        journalType: journal,
        entryDate: date,
        piece: piece || undefined,
        label,
        fiscalYearId: fiscalYearId === "none" ? undefined : fiscalYearId,
        documentId: documentId === "none" ? null : documentId,
        lines: validLines.map(l => ({
          accountId: l.accountId,
          label: l.label || undefined,
          debit: numberOr(l.debit, 0),
          credit: numberOr(l.credit, 0),
        })),
      });
      if (res.success) {
        toast.success("Écriture créée avec succès");
        router.push("/comptabilite");
      } else {
        toast.error(res.error ?? "Erreur");
      }
    });
  }

  const selectClass = "flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm transition-colors focus:outline-none focus:ring-1 focus:ring-ring disabled:cursor-not-allowed disabled:opacity-50";

  const accountsByClass = accounts.reduce<Record<string, AccountRow[]>>((acc, a) => {
    if (!acc[a.type]) acc[a.type] = [];
    acc[a.type].push(a);
    return acc;
  }, {});

  return (
    <div className="space-y-6 max-w-5xl">
      <div className="flex items-center gap-3">
        <PenLine className="h-6 w-6 text-primary" />
        <h1 className="text-2xl font-semibold">Nouvelle écriture comptable</h1>
      </div>

      <Card>
        <CardHeader><CardTitle className="text-base">Modèle (optionnel)</CardTitle></CardHeader>
        <CardContent className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="md:col-span-2">
            <Label>Charger un modèle</Label>
            <select value={templateId} onChange={(e) => handleTemplateChange(e.target.value)} className={selectClass}>
              <option value="none">Aucun — saisie libre</option>
              {JOURNAL_ENTRY_TEMPLATES.map((t) => (
                <option key={t.id} value={t.id}>{t.label}</option>
              ))}
            </select>
            <p className="text-xs text-muted-foreground mt-1">
              Pré-remplit le journal et les lignes. Saisissez le TTC pour calculer les montants.
            </p>
          </div>
          <div>
            <Label>Montant TTC (€)</Label>
            <Input
              type="text"
              inputMode="decimal"
              autoComplete="off"
              value={ttcAmount}
              onChange={(e) => handleTtcChange(e.target.value)}
              placeholder="0,00"
              disabled={templateId === "none"}
              className="text-right font-mono"
            />
          </div>
          {missingTemplateCodes.length > 0 && (
            <div className="md:col-span-3 flex items-start gap-2 p-3 rounded-md border border-warning-border bg-warning-soft text-sm text-warning">
              <AlertTriangle className="h-4 w-4 flex-shrink-0 mt-0.5" />
              <div className="flex-1">
                Compte(s) <strong>{missingTemplateCodes.join(", ")}</strong> absent(s) de votre plan comptable. Créez-les d&apos;abord via{" "}
                <Link href="/comptabilite/plan-comptable" className="underline">/comptabilite/plan-comptable</Link>
                {" "}ou sélectionnez un compte équivalent dans chaque ligne.
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base">En-tête de l’écriture</CardTitle></CardHeader>
        <CardContent className="grid grid-cols-2 md:grid-cols-3 gap-4">
          <div>
            <Label>Journal *</Label>
            <select value={journal} onChange={e => setJournal(e.target.value)} className={selectClass}>
              {JOURNALS.map(j => <option key={j.value} value={j.value}>{j.label}</option>)}
            </select>
          </div>
          <div>
            <Label>Date *</Label>
            <Input type="date" value={date} onChange={e => setDate(e.target.value)} />
          </div>
          <div>
            <Label>N° de pièce</Label>
            <Input value={piece} onChange={e => setPiece(e.target.value)} placeholder="FAC-001" />
          </div>
          <div className="col-span-2">
            <Label>Libellé *</Label>
            <Input value={label} onChange={e => setLabel(e.target.value)} placeholder="Ex : Loyer janvier 2026" />
          </div>
          <div>
            <Label>Exercice</Label>
            <select value={fiscalYearId} onChange={e => setFiscalYearId(e.target.value)} className={selectClass}>
              <option value="none">Sans exercice</option>
              {fiscalYears.map(fy => (
                <option key={fy.id} value={fy.id} disabled={fy.isClosed}>
                  {fy.year}{fy.isClosed ? " (clôturé)" : ""}
                </option>
              ))}
            </select>
          </div>
          <div className="col-span-2 md:col-span-3">
            <Label>Pièce GED</Label>
            <select value={documentId} onChange={e => setDocumentId(e.target.value)} className={selectClass}>
              <option value="none">Aucune pièce liée</option>
              {documents.map(document => (
                <option key={document.id} value={document.id}>
                  {document.fileName}{document.category ? ` — ${document.category}` : ""}
                </option>
              ))}
            </select>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <CardTitle className="text-base">Lignes d’écriture</CardTitle>
          <div className="flex items-center gap-2">
            <div className={"flex items-center gap-2 text-sm font-medium " + (isBalanced ? "text-success" : diff > 0 ? "text-danger" : "text-muted-foreground")}>
              {totalDebit > 0 && (isBalanced
                ? <><CheckCircle2 className="h-4 w-4" />Écriture équilibrée</>
                : <><AlertTriangle className="h-4 w-4" />Écart : {formatCurrency(diff)}</>
              )}
            </div>
            <Button variant="outline" size="sm" onClick={handleBalance} disabled={isBalanced || diff <= 0.01}>
              <Scale className="h-4 w-4" />
              Équilibrer
            </Button>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-64">Compte</TableHead>
                  <TableHead>Libellé ligne</TableHead>
                  <TableHead className="w-32">Débit (€)</TableHead>
                  <TableHead className="w-32">Crédit (€)</TableHead>
                  <TableHead className="w-10"></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {lines.map((l, i) => (
                  <TableRow key={l.id}>
                    <TableCell>
                      <select
                        value={l.accountId}
                        onChange={e => setLine(l.id, "accountId", e.target.value)}
                        className={selectClass + " font-mono"}
                      >
                        <option value="">Sélectionner un compte</option>
                        {frequentAccounts.length > 0 && (
                          <optgroup label="Comptes fréquents du journal">
                            {frequentAccounts.map(a => <option key={"frequent-" + a.id} value={a.id}>{a.code} — {a.label}</option>)}
                          </optgroup>
                        )}
                        {Object.entries(accountsByClass).sort((a, b) => a[0].localeCompare(b[0])).map(([cl, accs]) => (
                          <optgroup key={cl} label={"Classe " + cl}>
                            {accs.map(a => <option key={a.id} value={a.id}>{a.code} — {a.label}</option>)}
                          </optgroup>
                        ))}
                      </select>
                    </TableCell>
                    <TableCell>
                      <Input value={l.label} onChange={e => setLine(l.id, "label", e.target.value)} placeholder="Libellé (optionnel)" className="text-sm" />
                    </TableCell>
                    <TableCell>
                      <Input type="text" inputMode="decimal" autoComplete="off" value={l.debit}
                        id={`debit-${l.id}`} aria-label={`Débit de la ligne ${i + 1}`}
                        aria-invalid={errorField === `debit-${l.id}` || undefined}
                        aria-describedby={errorField === `debit-${l.id}` ? "journal-entry-error" : undefined}
                        onChange={e => setLine(l.id, "debit", e.target.value)}
                        onFocus={() => l.credit && setLine(l.id, "credit", "")}
                        className="text-right font-mono text-sm" placeholder="0,00" />
                    </TableCell>
                    <TableCell>
                      <Input type="text" inputMode="decimal" autoComplete="off" value={l.credit}
                        id={`credit-${l.id}`} aria-label={`Crédit de la ligne ${i + 1}`}
                        aria-invalid={errorField === `credit-${l.id}` || undefined}
                        aria-describedby={errorField === `credit-${l.id}` ? "journal-entry-error" : undefined}
                        onChange={e => setLine(l.id, "credit", e.target.value)}
                        onFocus={() => l.debit && setLine(l.id, "debit", "")}
                        className="text-right font-mono text-sm" placeholder="0,00" />
                    </TableCell>
                    <TableCell>
                      <Button aria-label="Supprimer la ligne" variant="ghost" size="icon" onClick={() => removeLine(l.id)} disabled={lines.length <= 2} className="h-8 w-8">
                        <Trash2 className="h-3 w-3" />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
              <TableFooter>
                <TableRow>
                  <TableCell colSpan={2} className="font-semibold">Totaux</TableCell>
                  <TableCell className={"text-right font-mono font-bold " + (totalDebit > 0 ? "text-success" : "")}>{formatCurrency(totalDebit)}</TableCell>
                  <TableCell className={"text-right font-mono font-bold " + (totalCredit > 0 ? "text-danger" : "")}>{formatCurrency(totalCredit)}</TableCell>
                  <TableCell />
                </TableRow>
              </TableFooter>
            </Table>
          </div>
          <div className="p-4 border-t">
            <Button variant="outline" size="sm" onClick={() => setLines(ls => [...ls, newLine()])}>
              <Plus className="h-4 w-4 mr-1" />Ajouter une ligne
            </Button>
          </div>
        </CardContent>
      </Card>

      {error && (
        <div id="journal-entry-error" ref={errorRef} tabIndex={-1} role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive outline-none">
          {error}
        </div>
      )}

      <div className="flex gap-3">
        <Button onClick={handleSubmit} disabled={isPending || !isBalanced || !label.trim()} size="lg">
          {isPending ? "Enregistrement..." : "Enregistrer l’écriture"}
        </Button>
        <Button variant="outline" size="lg" onClick={() => router.push("/comptabilite")}>Annuler</Button>
      </div>
    </div>
  );
}
