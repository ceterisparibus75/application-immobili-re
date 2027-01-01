"use client";

import { useState, useCallback, useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import {
  Card, CardContent, CardHeader, CardTitle, CardDescription,
} from "@/components/ui/card";
import {
  Upload, FileSpreadsheet, Loader2, CheckCircle2, AlertTriangle,
  ArrowRight, X, ArrowDownLeft, ArrowUpRight, Sparkles, FileText,
} from "lucide-react";
import {
  importBankStatement, previewBankStatement, type StatementReview,
  type ImportRow,
  type ImportBankStatementResult,
} from "@/actions/bank";
import {
  buildStatementRows,
  classifyStatementRows,
  type StatementCellValue,
  type StatementColumnMapping,
} from "@/lib/bank-statement-import";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

// ── Types ────────────────────────────────────────────────────────────────────

type Step = "upload" | "analyzing" | "mapping" | "preview" | "result";

type ParsedFile = {
  headers: string[];
  rows: Record<string, string>[];
  /** Valeurs typées (dates Excel, nombres), alignées sur `rows`. */
  cellValues?: Record<string, StatementCellValue>[];
  /** Numéro de ligne d'origine de chaque enregistrement (en-tête = ligne 1). */
  lineNumbers?: number[];
  /** Lignes vides intermédiaires, comptées comme « ignorées » (A237). */
  emptyLines?: number[];
  filename: string;
};

// Débit / crédit éventuellement dans 2 colonnes séparées (amountMode "split").
type ColumnMapping = StatementColumnMapping;

// ── Composant principal ──────────────────────────────────────────────────────

export default function ImportStatement({
  bankAccountId,
  societyId,
}: {
  bankAccountId: string;
  societyId: string;
}) {
  const router = useRouter();
  const fileInput = useRef<HTMLInputElement>(null);
  const [step, setStep] = useState<Step>("upload");
  const [file, setFile] = useState<ParsedFile | null>(null);
  const [mapping, setMapping] = useState<ColumnMapping>({
    date: "", amount: "", label: "", reference: "",
    debit: "", credit: "", amountMode: "single",
  });
  const [parsedRows, setParsedRows] = useState<ImportRow[]>([]);
  // Lignes en erreur (montant illisible, date inexistante…) : signalées avec leur motif à
  // l'aperçu ; l'import reste bloqué tant que l'utilisateur n'a pas confirmé les écarter.
  const [confirmSkipErrors, setConfirmSkipErrors] = useState(false);
  // Aucune ligne importable avec ce choix de colonnes : erreurs affichées à l'écran du mapping.
  const [mappingErrors, setMappingErrors] = useState<StatementRowError[]>([]);
  const [importing, setImporting] = useState(false);
  const [result, setResult] = useState<ImportBankStatementResult | null>(null);
  const [isPdf, setIsPdf] = useState(false);

  const [review,setReview]=useState<StatementReview | null>(null);
  const [checked,setChecked]=useState<number[]>([]);
  const [revision,setRevision]=useState(0);
  const [notice,setNotice]=useState("");
  useEffect(()=>{
    if(step!=="preview") return;
    let active=true;
    previewBankStatement(societyId,bankAccountId,parsedRows).then(data=>{
      if(active) setReview(data);
    }).catch(()=>{
      if(active) setReview({skipped:[],pairs:[],error:"Comparaison impossible. Actualisez l’aperçu avant de poursuivre."});
    });
    return ()=>{active=false};
  },[step,societyId,bankAccountId,parsedRows,revision]);

  function refreshReview(message=""){
    setNotice(message);
    setReview(null);
    setChecked([]);
    setRevision(n=>n+1);
  }
  const ready=review && !review.error && review.pairs.every((_,i)=>checked.includes(i));

  // ── Étape 1 : Upload ───────────────────────────────────────────────────

  const handleFile = useCallback(async (f: File) => {
    const isPdfFile = f.type === "application/pdf" || f.name.toLowerCase().endsWith(".pdf");

    if (isPdfFile) {
      // Flux PDF → analyse IA directe
      setIsPdf(true);
      setStep("analyzing");

      try {
        const formData = new FormData();
        formData.append("file", f);

        const res = await fetch("/api/bank/parse-pdf", {
          method: "POST",
          body: formData,
        });

        const data = (await res.json()) as { rows?: ImportRow[]; error?: string };

        if (!res.ok || !data.rows) {
          toast.error(data.error ?? "Erreur lors de l'analyse IA du PDF");
          setStep("upload");
          setIsPdf(false);
          return;
        }

        // Numéro d'opération dans l'ordre du relevé, pour les messages de rejet.
        setParsedRows(data.rows.map((row, i) => ({ ...row, line: i + 1 })));
        setConfirmSkipErrors(false);
        setFile({ headers: [], rows: [], filename: f.name });
        setStep("preview");
      } catch {
        toast.error("Impossible d'analyser le PDF. Vérifiez votre connexion.");
        setStep("upload");
        setIsPdf(false);
      }
      return;
    }

    // Flux CSV/XLSX existant
    setIsPdf(false);
    const buffer = await f.arrayBuffer();
    const { parseImportFile } = await import("@/lib/import-parser");
    let result: Awaited<ReturnType<typeof parseImportFile>>;
    try {
      result = await parseImportFile(Buffer.from(buffer), f.name, "browser");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Fichier illisible");
      return;
    }

    if (result.headers.length === 0) {
      toast.error("Fichier vide ou format non reconnu");
      return;
    }

    setFile({
      headers: result.headers,
      rows: result.rows,
      cellValues: result.cellValues,
      lineNumbers: result.lineNumbers,
      emptyLines: result.emptyLines,
      filename: f.name,
    });

    // Auto-détecter les colonnes par nom
    const lower = result.headers.map((h) => h.toLowerCase().trim());
    const autoMapping: ColumnMapping = {
      date: "",
      amount: "",
      label: "",
      reference: "",
      debit: "",
      credit: "",
      amountMode: "single",
    };

    for (let i = 0; i < lower.length; i++) {
      const h = lower[i];
      const original = result.headers[i];
      if (/date.*op|date.*val|date/i.test(h)) autoMapping.date ||= original;
      if (/montant|amount|solde/i.test(h) && !/solde.*apres|solde.*avant/i.test(h)) autoMapping.amount ||= original;
      if (/lib[eé]ll[eé]|label|description|motif|communication/i.test(h)) autoMapping.label ||= original;
      if (/r[eé]f[eé]rence|reference|ref\b/i.test(h)) autoMapping.reference ||= original;
      if (/d[eé]bit|debit/i.test(h)) autoMapping.debit ||= original;
      if (/cr[eé]dit|credit/i.test(h)) autoMapping.credit ||= original;
    }

    // Si on a trouvé débit ET crédit mais pas de montant unique → mode split
    if (autoMapping.debit && autoMapping.credit && !autoMapping.amount) {
      autoMapping.amountMode = "split";
    }

    setMapping(autoMapping);
    setStep("mapping");
  }, []);

  function handleDrop(e: React.DragEvent) {
    e.preventDefault();
    const f = e.dataTransfer.files[0];
    if (f) void handleFile(f);
  }

  function handleInputChange(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    if (f) void handleFile(f);
  }

  // ── Étape 2 : Mapping → Preview ────────────────────────────────────────

  function handleMapping() {
    if (!file) return;
    if (!mapping.date || !mapping.label) {
      toast.error("Les colonnes Date et Libellé sont obligatoires");
      return;
    }
    if (mapping.amountMode === "single" && !mapping.amount) {
      toast.error("La colonne Montant est obligatoire");
      return;
    }
    if (mapping.amountMode === "split" && (!mapping.debit && !mapping.credit)) {
      toast.error("Au moins une colonne Débit ou Crédit est requise");
      return;
    }

    // Aucune ligne retirée ici (A237) : chaque ligne du fichier est envoyée et reçoit un sort
    // (importée, rejetée avec son motif, ignorée ou doublon) ; montants et dates lus par les
    // règles communes (A235, A236), numéros de ligne d'origine conservés (A241).
    const rows: ImportRow[] = buildStatementRows(file, mapping);

    if (rows.length === 0) {
      toast.error("Aucune ligne dans ce fichier");
      return;
    }

    // Aucune ligne importable : pas d'aperçu, les motifs restent affichés sous le choix des colonnes.
    const decisions = classifyStatementRows(rows, []);
    if (!decisions.some((d) => d.kind === "new" || d.kind === "duplicate")) {
      const errors = decisions.flatMap((d) => (d.kind === "invalid" ? [{ line: d.line, reason: d.reason }] : []));
      setMappingErrors(errors);
      toast.error(
        errors.length > 0
          ? "Aucune ligne lisible avec ce choix de colonnes : voir les lignes en erreur"
          : "Aucune ligne valide trouvée avec ce mapping",
      );
      return;
    }

    setMappingErrors([]);
    setParsedRows(rows);
    setConfirmSkipErrors(false);
    setStep("preview");
  }

  // ── Étape 3 : Import ──────────────────────────────────────────────────

  async function handleImport() {
    // Toutes les lignes partent au serveur, qui donne son sort à chacune (les lignes en erreur
    // y sont rejetées avec leur motif) ; l'envoi attend la confirmation si l'aperçu en signale.
    const local = classifyStatementRows(parsedRows, []);
    const hasErrors = local.some((d) => d.kind === "invalid");
    const hasCandidates = local.some((d) => d.kind === "new" || d.kind === "duplicate");
    if (!ready || (hasErrors && !confirmSkipErrors) || !hasCandidates) return;
    setImporting(true);
    try {
      const res = review.token
        ? await importBankStatement(societyId,bankAccountId,parsedRows,{token:review.token,confirmed:true})
        : await importBankStatement(societyId, bankAccountId, parsedRows);
      if (res.success && res.data) {
        setResult(res.data);
        setStep("result");
        if (res.data.imported > 0) {
          toast.success(`${res.data.imported} transaction${res.data.imported > 1 ? "s" : ""} importée${res.data.imported > 1 ? "s" : ""}`);
        }
      } else {
        refreshReview(res.error ?? "Erreur lors de l’import");
      }
    } catch {
      refreshReview("Confirmation non reçue. Actualisez le compte et contrôlez les opérations avant de reprendre.");
    } finally {
      setImporting(false);
    }
  }

  function handleReset() {
    refreshReview();
    setStep("upload");
    setFile(null);
    setIsPdf(false);
    setMapping({ date: "", amount: "", label: "", reference: "", debit: "", credit: "", amountMode: "single" });
    setParsedRows([]);
    setConfirmSkipErrors(false);
    setMappingErrors([]);
    setResult(null);
    router.refresh();
  }

  // ── Render ─────────────────────────────────────────────────────────────

  if (step === "analyzing") {
    return (
      <Card className="border-0 shadow-brand bg-card rounded-xl">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base font-semibold text-foreground">
            <Upload className="h-4 w-4" />
            Importer un relevé
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="border-2 border-dashed border-[var(--color-brand-blue)]/40 rounded-xl p-6 text-center bg-[var(--color-brand-blue)]/5">
            <div className="flex items-center justify-center gap-2 mb-2">
              <Loader2 className="h-5 w-5 animate-spin text-[var(--color-brand-blue)]" />
              <Sparkles className="h-5 w-5 text-[var(--color-brand-blue)]" />
            </div>
            <p className="text-sm font-medium text-[var(--color-brand-deep)]">
              Analyse IA en cours…
            </p>
            <p className="text-xs text-muted-foreground mt-1">
              Claude lit votre relevé PDF et extrait les transactions
            </p>
          </div>
        </CardContent>
      </Card>
    );
  }

  if (step === "upload") {
    return (
      <Card className="border-0 shadow-brand bg-card rounded-xl">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base font-semibold text-foreground">
            <Upload className="h-4 w-4" />
            Importer un relevé
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={handleDrop}
            className="border-2 border-dashed border-border/60 rounded-xl p-6 text-center hover:border-[var(--color-brand-blue)]/40 transition-colors cursor-pointer"
            onClick={() => fileInput.current?.click()}
          >
            <Upload className="h-8 w-8 mx-auto mb-2 text-muted-foreground" />
            <p className="text-sm font-medium text-[var(--color-brand-deep)]">
              Glisser-déposer ou cliquer
            </p>
            <p className="text-xs text-muted-foreground mt-1">
              CSV, XLSX, PDF
            </p>
            <p className="text-xs text-muted-foreground mt-0.5 flex items-center justify-center gap-1">
              <Sparkles className="h-3 w-3 text-[var(--color-brand-blue)]" />
              PDF analysé automatiquement par IA
            </p>
            <input
              ref={fileInput}
              id="csv-upload"
              type="file"
              accept=".csv,.xlsx,.xls,.pdf"
              className="hidden"
              onChange={handleInputChange}
            />
          </div>
        </CardContent>
      </Card>
    );
  }

  if (step === "mapping" && file) {
    const headerOptions = file.headers.map((h) => ({ value: h, label: h }));

    return (
      <Card className="border-0 shadow-brand bg-card rounded-xl">
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <div>
              <CardTitle className="text-base font-semibold text-[var(--color-brand-deep)] flex items-center gap-2">
                <FileSpreadsheet className="h-4 w-4 text-[var(--color-brand-blue)]" />
                Mapping des colonnes
              </CardTitle>
              <CardDescription className="mt-1">
                {file.filename} — {file.rows.length} lignes détectées
              </CardDescription>
            </div>
            <Button aria-label="Annuler l'import" variant="ghost" size="icon" onClick={handleReset}>
              <X className="h-4 w-4" />
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {/* Mode montant */}
          <div>
            <Label className="text-xs text-muted-foreground mb-1 block">Mode montant</Label>
            <div className="flex gap-2">
              <Button
                variant={mapping.amountMode === "single" ? "default" : "outline"}
                size="sm"
                className="rounded-lg text-xs"
                onClick={() => setMapping((m) => ({ ...m, amountMode: "single" }))}
              >
                Colonne unique (+ / -)
              </Button>
              <Button
                variant={mapping.amountMode === "split" ? "default" : "outline"}
                size="sm"
                className="rounded-lg text-xs"
                onClick={() => setMapping((m) => ({ ...m, amountMode: "split" }))}
              >
                Débit / Crédit séparés
              </Button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label className="text-xs">Date *</Label>
              <NativeSelect
                value={mapping.date}
                onChange={(e) => setMapping((m) => ({ ...m, date: e.target.value }))}
                options={headerOptions}
                placeholder="— Colonne —"
              />
            </div>
            <div>
              <Label className="text-xs">Libellé *</Label>
              <NativeSelect
                value={mapping.label}
                onChange={(e) => setMapping((m) => ({ ...m, label: e.target.value }))}
                options={headerOptions}
                placeholder="— Colonne —"
              />
            </div>
            {mapping.amountMode === "single" ? (
              <div>
                <Label className="text-xs">Montant *</Label>
                <NativeSelect
                  value={mapping.amount}
                  onChange={(e) => setMapping((m) => ({ ...m, amount: e.target.value }))}
                  options={headerOptions}
                  placeholder="— Colonne —"
                />
              </div>
            ) : (
              <>
                <div>
                  <Label className="text-xs">Débit (sorties)</Label>
                  <NativeSelect
                    value={mapping.debit}
                    onChange={(e) => setMapping((m) => ({ ...m, debit: e.target.value }))}
                    options={headerOptions}
                    placeholder="— Colonne —"
                  />
                </div>
                <div>
                  <Label className="text-xs">Crédit (entrées)</Label>
                  <NativeSelect
                    value={mapping.credit}
                    onChange={(e) => setMapping((m) => ({ ...m, credit: e.target.value }))}
                    options={headerOptions}
                    placeholder="— Colonne —"
                  />
                </div>
              </>
            )}
            <div>
              <Label className="text-xs">Référence</Label>
              <NativeSelect
                value={mapping.reference}
                onChange={(e) => setMapping((m) => ({ ...m, reference: e.target.value }))}
                options={headerOptions}
                placeholder="— Optionnel —"
              />
            </div>
          </div>

          {/* Aperçu premières lignes */}
          <div className="bg-muted/80 rounded-lg p-3">
            <p className="text-xs font-medium text-muted-foreground mb-2">Aperçu (3 premières lignes)</p>
            <div className="space-y-1.5 text-xs">
              {file.rows.slice(0, 3).map((row, i) => (
                <div key={i} className="flex gap-3 items-center">
                  <span className="text-muted-foreground w-6">{i + 1}.</span>
                  {mapping.date && <span className="font-mono">{row[mapping.date]}</span>}
                  {mapping.amountMode === "single" && mapping.amount && (
                    <span className="font-mono font-semibold">{row[mapping.amount]}</span>
                  )}
                  {mapping.amountMode === "split" && (
                    <span className="font-mono font-semibold">
                      {row[mapping.debit] ? `-${row[mapping.debit]}` : `+${row[mapping.credit]}`}
                    </span>
                  )}
                  {mapping.label && (
                    <span className="truncate flex-1">{row[mapping.label]}</span>
                  )}
                </div>
              ))}
            </div>
          </div>

          {mappingErrors.length > 0 && (
            <RowErrorList
              errors={mappingErrors}
              title={`${mappingErrors.length} ligne${mappingErrors.length > 1 ? "s" : ""} en erreur`}
            />
          )}

          <Button onClick={handleMapping} className="w-full rounded-lg gap-1.5 bg-brand-gradient-soft hover:opacity-90 text-white">
            Vérifier et continuer
            <ArrowRight className="h-3.5 w-3.5" />
          </Button>
        </CardContent>
      </Card>
    );
  }

  if (step === "preview") {
    // Classement local (sans les opérations déjà en base) : lignes rejetées et ignorées
    // signalées avant l'import, avec leur motif ; le serveur refait le même classement.
    const localDecisions = classifyStatementRows(parsedRows, []);
    const candidates = localDecisions.filter((d) => d.kind === "new" || d.kind === "duplicate");
    const invalidRows = localDecisions.filter((d) => d.kind === "invalid");
    const ignoredRows = localDecisions.filter((d) => d.kind === "ignored");
    const skipped = new Set(review?.skipped);
    const candidateRows = candidates.filter(d=>!skipped.has(d.index)).map((d) => parsedRows[d.index]);
    const totalCredit = candidateRows.reduce((s, r) => s + (r.amount !== null && r.amount > 0 ? r.amount : 0), 0);
    const totalDebit = candidateRows.reduce((s, r) => s + (r.amount !== null && r.amount < 0 ? r.amount : 0), 0);
    const blocked = !ready || invalidRows.length > 0 && !confirmSkipErrors;
    const invalidErrors: StatementRowError[] = invalidRows.map((d) => ({ line: d.line, reason: d.kind === "invalid" ? d.reason : "" }));

    return (
      <Card className="border-0 shadow-brand bg-card rounded-xl">
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <div>
              <CardTitle className="text-base font-semibold text-[var(--color-brand-deep)] flex items-center gap-2">
                {isPdf && <Sparkles className="h-4 w-4 text-[var(--color-brand-blue)]" />}
                Vérification avant import
              </CardTitle>
              <CardDescription className="mt-1">
                {file?.filename && (
                  <span className="flex items-center gap-1">
                    <FileText className="h-3 w-3 shrink-0" />
                    {file.filename} —{" "}
                  </span>
                )}
                {parsedRows.length} ligne{parsedRows.length > 1 ? "s" : ""} lue{parsedRows.length > 1 ? "s" : ""} — les références identiques et concordantes seront écartées. En cas de doute, tout le fichier sera suspendu avant import.
                {isPdf && (
                  <span className="ml-1 text-[var(--color-brand-blue)]">· extrait par IA</span>
                )}
              </CardDescription>
            </div>
            <Button aria-label="Annuler l'import" variant="ghost" size="icon" onClick={handleReset}>
              <X className="h-4 w-4" />
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {notice && <p role="alert" className="text-sm text-danger">{notice}</p>}
          {!review && <p role="status">Comparaison avec les opérations du compte…</p>}
          {review?.error && <p role="alert" className="rounded-lg border p-3 text-sm text-danger">{review.error}</p>}
          {review?.possibleLines && <p className="text-sm break-words">Doublons possibles · lignes {review.possibleLines.join(", ")}</p>}
          {review && !review.error && skipped.size>0 && (
            <p className="text-sm">Lignes déjà comptées, exclues du total à importer · {review.skipped.map(i=>parsedRows[i].line ?? i+1).join(", ")}</p>
          )}
          {review && !review.error && review.pairs.map((pair,i)=>(
            <div key={i} className="rounded-lg border border-warning-border bg-warning-soft p-3 text-sm text-warning space-y-2 break-words">
              <strong>Doublon possible · {pair.lines.length===1?"ligne":"lignes"} {pair.lines.join(" et ")}</strong>
              <p>{pair.date.split("-").reverse().join("/")} · {pair.label} · {(pair.cents/100).toLocaleString("fr-FR",{style:"currency",currency:"EUR"})} par débit</p>
              {pair.present===1 && <p>Si vous reprenez un import interrompu, vérifiez qu’il existe bien un second débit sur le relevé.</p>}
              <p>{pair.present===1?"Un débit figure déjà sur ce compte. Un seul sera ajouté.":"Aucun débit identique sur ce compte. Deux seront ajoutés."}</p>
              <label className="flex items-start gap-2 py-2">
                <input type="checkbox" className="mt-1 h-5 w-5 shrink-0" disabled={importing} checked={checked.includes(i)}
                  onChange={e=>setChecked(e.target.checked?[...checked,i]:checked.filter(n=>n!==i))}/>
                J’ai vérifié le relevé et je confirme deux débits distincts sans référence.
              </label>
            </div>
          ))}
          {review && <Button variant="outline" disabled={importing} onClick={()=>refreshReview()}>Actualiser l’aperçu</Button>}
          {/* Résumé */}
          {review && !review.error && <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="bg-muted/80 rounded-lg p-3 text-center">
              <p className="text-xs text-muted-foreground">À importer</p>
              <p className="text-lg font-bold text-[var(--color-brand-deep)]">{candidateRows.length}</p>
            </div>
            <div className="bg-success-soft/50 rounded-lg p-3 text-center">
              <p className="text-xs text-muted-foreground">Entrées</p>
              <p className="text-lg font-bold text-success">
                +{totalCredit.toLocaleString("fr-FR", { maximumFractionDigits: 2 })} €
              </p>
            </div>
            <div className="bg-danger-soft/50 rounded-lg p-3 text-center">
              <p className="text-xs text-muted-foreground">Sorties</p>
              <p className="text-lg font-bold text-danger">
                {totalDebit.toLocaleString("fr-FR", { maximumFractionDigits: 2 })} €
              </p>
            </div>
          </div>}

          {invalidRows.length > 0 && (
            <RowErrorList
              errors={invalidErrors}
              title={`${invalidRows.length} ligne${invalidRows.length > 1 ? "s" : ""} en erreur ne ${invalidRows.length > 1 ? "seront" : "sera"} pas importée${invalidRows.length > 1 ? "s" : ""}`}
            >
              <label className="mt-2 flex items-center gap-2 font-medium">
                <input
                  type="checkbox"
                  className="h-4 w-4"
                  checked={confirmSkipErrors}
                  onChange={(e) => setConfirmSkipErrors(e.target.checked)}
                />
                Importer sans les {invalidRows.length} ligne{invalidRows.length > 1 ? "s" : ""} en erreur
              </label>
              <p className="mt-1 text-muted-foreground">
                Sinon, corrigez le fichier (ou le choix des colonnes) puis relancez l&apos;import.
              </p>
            </RowErrorList>
          )}

          {ignoredRows.length > 0 && (
            <div className="rounded-lg border border-border/60 bg-muted/60 p-3 text-xs text-foreground">
              <p className="font-medium">
                {ignoredRows.length} ligne{ignoredRows.length > 1 ? "s" : ""} ignorée{ignoredRows.length > 1 ? "s" : ""} (vide{ignoredRows.length > 1 ? "s" : ""} ou de total)
              </p>
              <ul className="mt-1.5 space-y-0.5 text-muted-foreground">
                {ignoredRows.slice(0, 5).map((d) => (
                  <li key={d.index}>{d.kind === "ignored" ? d.reason : ""}</li>
                ))}
              </ul>
            </div>
          )}

          {/* Liste */}
          <div className="max-h-64 overflow-y-auto divide-y divide-border/30 rounded-lg border border-border/40">
            {candidateRows.slice(0, 50).map((row, i) => {
              const amount = row.amount ?? 0;
              const isCredit = amount >= 0;
              return (
                <div key={i} className="flex items-center gap-2 px-3 py-2 text-xs">
                  <div className={`flex h-5 w-5 shrink-0 items-center justify-center rounded ${
                    isCredit ? "bg-success-soft" : "bg-danger-soft"
                  }`}>
                    {isCredit
                      ? <ArrowDownLeft className="h-2.5 w-2.5 text-success" />
                      : <ArrowUpRight className="h-2.5 w-2.5 text-danger" />
                    }
                  </div>
                  <span className="text-muted-foreground w-20 shrink-0 font-mono">{row.transactionDate}</span>
                  <span className="flex-1 truncate">{row.label}</span>
                  <span className={`font-mono font-semibold shrink-0 ${
                    isCredit ? "text-success" : "text-danger"
                  }`}>
                    {isCredit ? "+" : ""}{amount.toLocaleString("fr-FR", { minimumFractionDigits: 2 })} €
                  </span>
                </div>
              );
            })}
            {candidateRows.length > 50 && (
              <div className="px-3 py-2 text-xs text-muted-foreground text-center">
                … et {candidateRows.length - 50} autres lignes
              </div>
            )}
          </div>

          <div className="flex gap-2">
            <Button variant="outline" disabled={importing} onClick={() => {if(isPdf) handleReset(); else {refreshReview(); setStep("mapping");}}} className="flex-1 rounded-lg">
              Retour
            </Button>
            <Button
              onClick={handleImport}
              disabled={importing || blocked || candidateRows.length === 0}
              title={blocked ? "Vérifiez les alertes de l’aperçu" : undefined}
              className="flex-1 h-auto whitespace-normal rounded-lg gap-1.5 bg-brand-gradient-soft hover:opacity-90 text-white"
            >
              {importing ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Import en cours…
                </>
              ) : (
                <>
                  <Upload className="h-3.5 w-3.5" />
                  Importer {candidateRows.length} transaction{candidateRows.length > 1 ? "s" : ""}
                </>
              )}
            </Button>
          </div>
        </CardContent>
      </Card>
    );
  }

  if (step === "result" && result) {
    return (
      <Card className="border-0 shadow-brand bg-card rounded-xl">
        <CardContent className="py-8 text-center space-y-4">
          <CheckCircle2 className="h-10 w-10 mx-auto text-success" />
          <div>
            <p className="text-lg font-semibold text-[var(--color-brand-deep)]">Import terminé</p>
            <p className="text-xs text-muted-foreground mt-1">
              {result.totalRows} ligne{result.totalRows > 1 ? "s" : ""} dans le fichier : {result.imported} importée{result.imported > 1 ? "s" : ""}, {result.skipped} rejetée{result.skipped > 1 ? "s" : ""}, {result.ignored} ignorée{result.ignored > 1 ? "s" : ""}, {result.duplicates} doublon{result.duplicates > 1 ? "s" : ""}
            </p>
            <div className="flex justify-center gap-6 mt-3 text-sm">
              <div>
                <p className="text-2xl font-bold text-success">{result.imported}</p>
                <p className="text-xs text-muted-foreground">importée{result.imported > 1 ? "s" : ""}</p>
              </div>
              <div>
                <p className="text-2xl font-bold text-warning">{result.duplicates}</p>
                <p className="text-xs text-muted-foreground">doublon{result.duplicates > 1 ? "s" : ""} écarté{result.duplicates > 1 ? "s" : ""}</p>
              </div>
              <div>
                <p className="text-2xl font-bold text-danger">{result.skipped}</p>
                <p className="text-xs text-muted-foreground">rejetée{result.skipped > 1 ? "s" : ""}</p>
              </div>
              <div>
                <p className="text-2xl font-bold text-muted-foreground">{result.ignored}</p>
                <p className="text-xs text-muted-foreground">ignorée{result.ignored > 1 ? "s" : ""}</p>
              </div>
            </div>
            {result.duplicates > 0 && (
              <p className="text-xs text-muted-foreground mt-3 flex items-center justify-center gap-1">
                <AlertTriangle className="h-3 w-3" />
                Doublons écartés : même identifiant bancaire sur ce compte
              </p>
            )}
          </div>
          {result.possibleDuplicateCount > 0 && (
            <div role="alert" className="mx-auto max-w-xl rounded-lg border border-warning/40 bg-warning-soft/50 p-3 text-left text-xs text-foreground">
              <p className="flex items-center gap-1.5 font-medium">
                <AlertTriangle className="h-3.5 w-3.5 text-warning" />
                {result.possibleDuplicateCount} doublon{result.possibleDuplicateCount > 1 ? "s" : ""} possible{result.possibleDuplicateCount > 1 ? "s" : ""} importé{result.possibleDuplicateCount > 1 ? "s" : ""} — à vérifier
              </p>
              <p className="mt-1 text-muted-foreground">
                Même montant et même libellé qu’une opération existante à un jour près. Supprimez l’opération dans la liste si c’est bien un doublon.
              </p>
              <ul className="mt-1.5 space-y-0.5">
                {result.possibleDuplicates.slice(0, 20).map((d) => (
                  <li key={d.line}>
                    Ligne {d.line} : {d.transactionDate.split("-").reverse().join("/")} — {d.label} — {d.amount.toLocaleString("fr-FR", { minimumFractionDigits: 2 })} €
                  </li>
                ))}
              </ul>
            </div>
          )}
          {result.rejected.length > 0 && (
            <div role="alert" className="mx-auto max-w-xl rounded-lg border border-danger/40 bg-danger-soft/50 p-3 text-left text-xs text-foreground">
              <p className="flex items-center gap-1.5 font-medium">
                <AlertTriangle className="h-3.5 w-3.5 text-danger" />
                Lignes non importées
              </p>
              <ul className="mt-1.5 space-y-0.5">
                {result.rejected.slice(0, 20).map((r) => (
                  <li key={r.line}>{r.reason}</li>
                ))}
              </ul>
              {result.skipped > 20 && (
                <p className="mt-1 text-muted-foreground">… et {result.skipped - 20} autre{result.skipped - 20 > 1 ? "s" : ""}</p>
              )}
            </div>
          )}
          {result.ignoredRows.length > 0 && (
            <div className="mx-auto max-w-xl rounded-lg border border-border/60 bg-muted/60 p-3 text-left text-xs text-foreground">
              <p className="font-medium">Lignes ignorées</p>
              <ul className="mt-1.5 space-y-0.5 text-muted-foreground">
                {result.ignoredRows.slice(0, 20).map((r) => (
                  <li key={r.line}>{r.reason}</li>
                ))}
              </ul>
              {result.ignored > 20 && (
                <p className="mt-1 text-muted-foreground">… et {result.ignored - 20} autre{result.ignored - 20 > 1 ? "s" : ""}</p>
              )}
            </div>
          )}
          <Button onClick={handleReset} variant="outline" className="rounded-lg">
            Nouvel import
          </Button>
        </CardContent>
      </Card>
    );
  }

  return null;
}

// ── Lignes en erreur ──────────────────────────────────────────────────────────

type StatementRowError = { line: number; reason: string };

function RowErrorList({
  errors,
  title,
  children,
}: {
  errors: StatementRowError[];
  title: string;
  children?: React.ReactNode;
}) {
  return (
    <div role="alert" className="rounded-lg border border-danger/40 bg-danger-soft/50 p-3 text-xs text-foreground">
      <p className="flex items-center gap-1.5 font-medium">
        <AlertTriangle className="h-3.5 w-3.5 text-danger" />
        {title}
      </p>
      <ul className="mt-1.5 max-h-40 space-y-0.5 overflow-y-auto text-muted-foreground">
        {errors.slice(0, 50).map((error) => (
          <li key={error.line}>{error.reason}</li>
        ))}
      </ul>
      {errors.length > 50 && (
        <p className="mt-1 text-muted-foreground">… et {errors.length - 50} autre{errors.length - 50 > 1 ? "s" : ""}</p>
      )}
      {children}
    </div>
  );
}
