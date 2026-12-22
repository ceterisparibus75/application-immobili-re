"use client";

import { classify, kinds, suggestAsset, type Kind } from "@/lib/charge-control";
import { useRouter } from "next/navigation";
import { collectDrop, relativeName, selectLocalFiles, type FolderSelection } from "@/lib/folder-import";
import { FolderOpen } from "lucide-react";
import { useState, useRef } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatCurrency } from "@/lib/utils";
import { analyzeChargePdf, chargeFingerprint, stageChargeOriginal } from "@/lib/analyze-charge-pdf";
import { cents, invoiceSchema, suggestCategory, type CategoryChoice, type ChargeImport } from "@/lib/charge-import";
import { importChargeInvoice } from "@/actions/charge-import";

type Review = {
  location?:string; lotHints?:string[]; documentId?: string; file: File; doc: ChargeImport; checked?: boolean; saved?: boolean;
  error?: string; similar?: import("@/lib/charge-duplicate").Duplicate; allowSimilar?: boolean;
};
const methods: Record<string, string> = {
  TANTIEME: "Tantièmes", SURFACE: "Surface", NB_LOTS: "Parts égales", COMPTEUR: "Compteur", PERSONNALISE: "Clé personnalisée",
};
const selectStyle = "block h-9 w-full rounded-md border bg-background px-2 text-sm";
const fields = [
  ["supplier", "Fournisseur"], ["reference", "N° de facture"], ["total", "Total TTC (€)"],
  ["date", "Date de facture"], ["periodStart", "Début de période"], ["periodEnd", "Fin de période"],
] as const;

export function ImportInvoices({ societyId, buildings, categories, initialBuilding }: {
  societyId: string; buildings: { id: string; name: string; addressLine1?:string; lots?:{number:string}[] }[]; categories: CategoryChoice[]; initialBuilding: string;
}) {
  const router = useRouter();
  const picker = useRef<HTMLInputElement | null>(null);
  const [selection, setSelection] = useState<FolderSelection | null>(null);
  const [building, setBuilding] = useState(initialBuilding);
  const [rows, setRows] = useState<Review[]>([]);
  const [busy, setBusy] = useState("");
  const [errors, setErrors] = useState<string[]>([]);
  const ready = rows.filter(r => r.checked && !r.saved);
  const update = (row: Review, patch: Partial<Review>) =>
    setRows(prev => prev.map(r => r.file === row.file ? { ...r, ...patch } : r));

  async function read(files: File[]) {
    const seen = new Set(rows.map(r => r.doc.fingerprint));
    setErrors([]);
    for (const [index, file] of files.entries()) {
      setBusy(`Lecture IA · ${index + 1} / ${files.length} · ${relativeName(file)}`);
      try {
        if (file.type !== "application/pdf" || file.size > 20 * 1024 * 1024) throw Error("PDF de 20 Mo maximum requis.");
        const fingerprint = await chargeFingerprint(file);
        if (seen.has(fingerprint)) throw Error("PDF déjà sélectionné.");
        const data = await analyzeChargePdf(file);
        if (!data || data.error) throw Error(data?.error || "Lecture impossible.");
        const lines = Array.isArray(data.lines) && data.lines.length ? data.lines : [data];
        const location=String(data.buildingAddress??"").slice(0,200);
        const lotHints=Array.isArray(data.lotNumbers)?data.lotNumbers.slice(0,100).map(String):[];
        const suggested=suggestAsset(location,buildings);
        const target=suggested && building && suggested!==building ? "" : suggested||building;
        const doc: ChargeImport = {
          fingerprint, supplier: String(data.supplierName ?? ""), reference: String(data.invoiceNumber ?? ""),
          total: String(data.amount ?? ""), paid: false, date: String(data.date ?? ""),
          periodStart: String(data.periodStart ?? ""), periodEnd: String(data.periodEnd ?? ""),
          lines: lines.map(l => ({
            kind: classify(String(l.description ?? ""), "kind" in l ? l.kind : undefined),
            ...(classify(String(l.description ?? ""), "kind" in l ? l.kind : undefined)==="previous" ? {} :
              { periodStart: l.periodStart || undefined, periodEnd: l.periodEnd || undefined }),
            description: String(l.description ?? ""), amount: String(l.amount ?? ""), buildingId: target,
            categoryId: suggestCategory(categories, target, String(l.categoryHint ?? l.description ?? "")),
          })),
        };
        seen.add(fingerprint);
        setRows(prev => [...prev, { file, doc,location,lotHints }]);
      } catch (e) {
        setErrors(prev => [...prev, relativeName(file) + " · " + (e instanceof Error ? e.message : "Lecture impossible")]);
      }
    }
    setBusy("");
  }

  async function save() {
    for (const row of ready) {
      setBusy("Enregistrement · " + row.file.name);
      try {
        const result = await importChargeInvoice(societyId, row.doc, await stageChargeOriginal(row.file), row.allowSimilar ? row.similar?.token : undefined);
        if (result.error) update(row, { error: result.error, similar: result.duplicate, allowSimilar: false, checked: false });
        else if ("documentId" in result) update(row, { documentId: result.documentId, saved: true, checked: false, error: undefined });
      } catch {
        update(row, { error: "Connexion interrompue. Vérifiez les charges avant de réessayer.", checked: false });
      }
    }
    setBusy("");
  }

  const options = buildings.map(b => <option key={b.id} value={b.id}>{b.name}</option>);
  return (
    <div className="space-y-4">
      <fieldset disabled={!!busy} className="grid gap-4 rounded-xl border bg-muted/30 p-5 text-sm sm:grid-cols-2">
        <label>Immeuble par défaut<select className={selectStyle} value={building} onChange={e => setBuilding(e.target.value)}>
          <option value="">Choisir par poste</option>{options}
        </select></label>
        <label>Choisir une ou plusieurs factures
          <Input type="file" multiple accept="application/pdf" onChange={e => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = "";
            void read(files);
          }} />
        </label>
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border-2 border-dashed bg-background p-4 sm:col-span-2 hover:border-primary"
          onDragOver={e => e.preventDefault()} onDrop={async e => {
            e.preventDefault();
            if (busy) return;
            setBusy("Lecture des dossiers…");
            try { setSelection(await collectDrop(e.dataTransfer, true)); }
            catch { setErrors(["Dossier illisible. Utilisez le sélecteur."]); }
            finally { setBusy(""); }
          }}>
          <span>Déposez ici vos dossiers, sous-dossiers ou PDF</span>
          <Button type="button" variant="outline" onClick={() => picker.current?.click()}><FolderOpen className="h-4 w-4" />Choisir un dossier</Button>
          <input type="file" multiple hidden ref={el => { picker.current = el; el?.setAttribute("webkitdirectory", ""); }}
            onChange={e => { setSelection(selectLocalFiles(Array.from(e.target.files ?? []), true)); e.target.value = ""; }} />
        </div>
        {selection && <div className="space-y-3 sm:col-span-2">
          <p>{selection.files.length} PDF à analyser · {selection.ignored.length} élément(s) ignoré(s)</p>
          <ul className="max-h-44 overflow-auto break-all text-xs">
            {selection.files.map((file, i) => <li key={i} className="flex items-center justify-between gap-2 border-b py-1">
              {relativeName(file)}
              <button type="button" className="text-primary underline" onClick={() => setSelection({ ...selection, files: selection.files.filter(f => f !== file) })}>Retirer</button>
            </li>)}
            {selection.ignored.map((path, i) => <li className="text-muted-foreground" key={"skip" + i}>Ignoré · {path}</li>)}
          </ul>
          <Button disabled={!selection.files.length} onClick={() => { setSelection(null); void read(selection.files); }}>Lancer la lecture IA ({selection.files.length})</Button>
          <Button variant="ghost" onClick={() => setSelection(null)}>Annuler</Button>
        </div>}
      </fieldset>
      {busy && <p role="status" className="break-all text-sm text-primary">{busy}</p>}
      {errors.map((e, i) => <p role="alert" key={i} className="text-sm text-destructive">{e}</p>)}
      {rows.map(row => {
        const { doc } = row;
        const carried = doc.lines.filter(l=>l.kind==="previous").reduce((s,l)=>s+cents(l.amount),0);
        const delta = cents(doc.total) - doc.lines.reduce((s, l) => s + cents(l.amount), 0);
        const validation = invoiceSchema.safeParse(doc);
        const edit = (patch: Partial<ChargeImport>) => update(row, {
          doc: { ...doc, ...patch }, checked: false, similar: undefined, allowSimilar: false, error: undefined,
        });
        const changeLine = (index: number, patch: Partial<ChargeImport["lines"][number]>) =>
          edit({ lines: doc.lines.map((l, i) => i === index ? { ...l, ...patch } : l) });
        return (
          <section key={doc.fingerprint} className="space-y-4 rounded-xl border bg-card p-5 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="break-all font-semibold">{relativeName(row.file)} · {formatCurrency(cents(doc.total) / 100)}</h2>
              <Button variant="outline" size="sm" onClick={() => {
                const url = URL.createObjectURL(row.file);
                window.open(url, "_blank", "noopener,noreferrer");
                setTimeout(() => URL.revokeObjectURL(url), 60000);
              }}>Lire le PDF</Button>
              {row.saved ? <Link target="_blank" href={`/documents?documentId=${row.documentId}`} className="text-success underline">Importée · {doc.lines.filter(l=>l.kind !== "previous").length} dépense(s) · Voir dans la GED</Link> :
                <Button variant="ghost" size="sm" disabled={!!busy} onClick={() => setRows(prev => prev.filter(r => r !== row))}>Retirer</Button>}
            </div>
            {!row.saved && <fieldset className="space-y-4" disabled={busy.startsWith("Enregistrement")}>
              <div className="grid gap-3 sm:grid-cols-3">
                {fields.map(([key, title], i) => <label key={key}>{title}
                  <Input type={i >= 3 ? "date" : "text"} value={doc[key]} onChange={e => edit({ [key]: e.target.value })} />
                </label>)}
              </div>
              {(row.location || !!row.lotHints?.length) && <p className="rounded-lg bg-info-soft p-3">
                Bien lu sur la pièce · {row.location || "Adresse à confirmer"} · Lots cités · {row.lotHints?.join(", ") || "Non précisés"}.
                {" "}Lots retrouvés dans les immeubles choisis · {row.lotHints?.filter(n=>buildings.some(b=>doc.lines.some(l=>l.buildingId===b.id)&&b.lots?.some(l=>l.number===n))).join(", ") || "Aucun"}.
                Les clés de la catégorie restent applicables. Vérifiez-les avant validation.
              </p>}
              <label className="flex items-center gap-2"><input type="checkbox" checked={doc.paid} onChange={e => edit({ paid: e.target.checked })} />Fournisseur déjà réglé</label>
              <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-4">
                <h3 className="font-semibold">Ventilation par poste</h3>
                {doc.lines.length > 1 && <select aria-label="Appliquer un immeuble à toute la facture"
                  className="h-9 max-w-full rounded-md border bg-background px-2" value="" onChange={e => {
                    const buildingId = e.target.value;
                    if (buildingId) edit({ lines: doc.lines.map(l => l.buildingId === buildingId ? l : {
                      ...l, buildingId, categoryId: suggestCategory(categories, buildingId, l.description),
                    }) });
                  }}>
                  <option value="">Appliquer un immeuble à tous les postes</option>{options}
                </select>}
              </div>
              <div className="rounded-lg border p-3">
                <strong>Nouvelles dépenses · {formatCurrency((cents(doc.total)-carried-delta)/100)}</strong>
                <span className="ml-3">Solde reporté exclu · {formatCurrency(carried/100)}</span>
                <p className="mt-1 text-muted-foreground">Le report reste visible sur le justificatif et ne crée pas de charge. Vérifiez la période et la catégorie de chaque poste selon les baux.</p>
              </div>
              {doc.lines.map((line, i) => {
                const choices = categories.filter(c => c.buildingId === line.buildingId);
                const cat = choices.find(c => c.id === line.categoryId);
                return (
                  <div key={i} className="grid items-start gap-2 rounded-lg bg-muted/30 p-3 sm:grid-cols-2 lg:grid-cols-[2fr_1fr_2fr_2fr_auto]">
                    <div className="grid gap-2 sm:col-span-full sm:grid-cols-3">
                      <label>Nature du poste<select className={selectStyle} value={line.kind ?? "other"} onChange={e => changeLine(i,{kind:e.target.value as Kind,categoryId:"",periodStart:undefined,periodEnd:undefined})}>
                        {Object.entries(kinds).map(([k,v])=><option key={k} value={k}>{v}</option>)}
                      </select></label>
                      {line.kind==="previous" ? <p className="self-center text-warning">Exclu des charges et de la refacturation</p> : <>
                        <label>Du<Input type="date" value={line.periodStart ?? doc.periodStart} onChange={e=>changeLine(i,{periodStart:e.target.value || undefined})}/></label>
                        <label>Au<Input type="date" value={line.periodEnd ?? doc.periodEnd} onChange={e=>changeLine(i,{periodEnd:e.target.value || undefined})}/></label>
                      </>}
                    </div>
                    <label>Libellé<Input value={line.description} onChange={e => changeLine(i, { description: e.target.value })} /></label>
                    <label>TTC (€)<Input inputMode="decimal" value={line.amount} onChange={e => changeLine(i, { amount: e.target.value })} /></label>
                    <label>Immeuble<select className={selectStyle} value={line.buildingId} onChange={e => changeLine(i, {
                      buildingId: e.target.value, categoryId: suggestCategory(categories, e.target.value, line.description),
                    })}><option value="">Choisir</option>{options}</select></label>
                    {line.kind==="previous" ? <div/> : <div><label>Catégorie<select className={selectStyle} value={line.categoryId} onChange={e => changeLine(i, { categoryId: e.target.value })}>
                      <option value="">Choisir</option>{choices.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select></label>
                      {cat && <p className="mt-1 text-xs text-muted-foreground">{cat.rate === 0 ? "Propriétaire" : `${methods[cat.method]} · ${formatCurrency(cents(line.amount) * cat.rate / 100)} récupérables avant prorata`}</p>}
                      {line.buildingId && !choices.length && <div className="text-xs text-primary">
                        <Link target="_blank" href={`/charges/categories/nouvelle?buildingId=${line.buildingId}`}>Créer une catégorie</Link>
                        <button className="ml-2 underline" onClick={() => router.refresh()}>Actualiser</button>
                      </div>}
                    </div>}
                    <Button className="mt-5" variant="ghost" size="sm" disabled={doc.lines.length === 1}
                      onClick={() => edit({ lines: doc.lines.filter((_, n) => n !== i) })}>Supprimer</Button>
                  </div>
                );
              })}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Button variant="outline" size="sm" disabled={doc.lines.length >= 100} onClick={() => edit({ lines: [...doc.lines, {
                  buildingId: doc.lines[0].buildingId, categoryId: "", description: "", amount: delta > 0 ? (delta / 100).toFixed(2) : "",
                }] })}>+ Ajouter un poste</Button>
                <span className={delta ? "text-destructive" : "text-muted-foreground"}>Reste à ventiler · {formatCurrency(delta / 100)}</span>
              </div>
              {!validation.success && <p className="text-muted-foreground">{validation.error.issues[0].message}</p>}
              {row.error && <p role="alert" className="text-destructive">{row.error}</p>}
              {row.similar && <a className="text-primary underline" target="_blank" rel="noopener noreferrer" href={`/charges/${row.similar.id}`}>Ouvrir la charge existante</a>}
              {row.similar && <label className="flex gap-2"><input type="checkbox" checked={!!row.allowSimilar}
                onChange={e => update(row, { allowSimilar: e.target.checked, checked: false })} />J’ai vérifié que cette facture est distincte.</label>}
              <label className="flex gap-2 font-medium"><input type="checkbox" checked={!!row.checked}
                disabled={!validation.success || (row.similar && !row.allowSimilar)}
                onChange={e => update(row, { checked: e.target.checked })} />J’ai vérifié la facture et sa ventilation</label>
            </fieldset>}
          </section>
        );
      })}
      {!!rows.length && <div className="sticky bottom-2 flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-background p-4 shadow">
        <Link href="/charges" className="text-sm text-primary">Voir les charges · {rows.filter(r => r.saved).length} facture(s) importée(s)</Link>
        <Button onClick={save} disabled={!ready.length || !!busy}>Importer la sélection ({ready.length}) · {formatCurrency(ready.reduce((s, r) => s + r.doc.lines.reduce((a,l)=>a+(l.kind==="previous"?0:cents(l.amount)),0), 0) / 100)}</Button>
      </div>}
    </div>
  );
}
