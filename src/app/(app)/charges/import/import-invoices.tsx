"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatCurrency } from "@/lib/utils";
import { analyzeChargePdf, chargeFingerprint, stageChargeOriginal } from "@/lib/analyze-charge-pdf";
import { cents, invoiceSchema, suggestCategory, type CategoryChoice, type ChargeImport } from "@/lib/charge-import";
import { importChargeInvoice } from "@/actions/charge-import";

type Review = {
  documentId?: string; file: File; doc: ChargeImport; checked?: boolean; saved?: boolean;
  error?: string; similar?: boolean; allowSimilar?: boolean;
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
  societyId: string; buildings: { id: string; name: string }[]; categories: CategoryChoice[]; initialBuilding: string;
}) {
  const router = useRouter();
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
      setBusy(`Lecture IA · ${index + 1} / ${files.length} · ${file.name}`);
      try {
        if (file.type !== "application/pdf" || file.size > 20 * 1024 * 1024) throw Error("PDF de 20 Mo maximum requis.");
        const fingerprint = await chargeFingerprint(file);
        if (seen.has(fingerprint)) throw Error("PDF déjà sélectionné.");
        const data = await analyzeChargePdf(file);
        if (!data || data.error) throw Error(data?.error || "Lecture impossible.");
        const lines = Array.isArray(data.lines) && data.lines.length ? data.lines : [data];
        const doc: ChargeImport = {
          fingerprint, supplier: String(data.supplierName ?? ""), reference: String(data.invoiceNumber ?? ""),
          total: String(data.amount ?? ""), paid: false, date: String(data.date ?? ""),
          periodStart: String(data.periodStart ?? ""), periodEnd: String(data.periodEnd ?? ""),
          lines: lines.map(l => ({
            description: String(l.description ?? ""), amount: String(l.amount ?? ""), buildingId: building,
            categoryId: suggestCategory(categories, building, String(l.categoryHint ?? l.description ?? "")),
          })),
        };
        seen.add(fingerprint);
        setRows(prev => [...prev, { file, doc }]);
      } catch (e) {
        setErrors(prev => [...prev, file.name + " · " + (e instanceof Error ? e.message : "Lecture impossible")]);
      }
    }
    setBusy("");
  }

  async function save() {
    for (const row of ready) {
      setBusy("Enregistrement · " + row.file.name);
      try {
        const result = await importChargeInvoice(societyId, row.doc, await stageChargeOriginal(row.file), row.allowSimilar);
        if (result.error) update(row, { error: result.error, similar: "similar" in result && result.similar, checked: false });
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
      </fieldset>
      {busy && <p role="status" className="break-all text-sm text-primary">{busy}</p>}
      {errors.map((e, i) => <p role="alert" key={i} className="text-sm text-destructive">{e}</p>)}
      {rows.map(row => {
        const { doc } = row;
        const delta = cents(doc.total) - doc.lines.reduce((s, l) => s + cents(l.amount), 0);
        const validation = invoiceSchema.safeParse(doc);
        const edit = (patch: Partial<ChargeImport>) => update(row, {
          doc: { ...doc, ...patch }, checked: false, similar: false, allowSimilar: false, error: undefined,
        });
        const changeLine = (index: number, patch: Partial<ChargeImport["lines"][number]>) =>
          edit({ lines: doc.lines.map((l, i) => i === index ? { ...l, ...patch } : l) });
        return (
          <section key={doc.fingerprint} className="space-y-4 rounded-xl border bg-card p-5 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="break-all font-semibold">{row.file.name} · {formatCurrency(cents(doc.total) / 100)}</h2>
              <Button variant="outline" size="sm" onClick={() => {
                const url = URL.createObjectURL(row.file);
                window.open(url, "_blank", "noopener,noreferrer");
                setTimeout(() => URL.revokeObjectURL(url), 60000);
              }}>Lire le PDF</Button>
              {row.saved ? <Link target="_blank" href={`/documents?documentId=${row.documentId}`} className="text-success underline">Importée · {doc.lines.length} poste(s) · Voir dans la GED</Link> :
                <Button variant="ghost" size="sm" disabled={!!busy} onClick={() => setRows(prev => prev.filter(r => r !== row))}>Retirer</Button>}
            </div>
            {!row.saved && <fieldset className="space-y-4" disabled={busy.startsWith("Enregistrement")}>
              <div className="grid gap-3 sm:grid-cols-3">
                {fields.map(([key, title], i) => <label key={key}>{title}
                  <Input type={i >= 3 ? "date" : "text"} value={doc[key]} onChange={e => edit({ [key]: e.target.value })} />
                </label>)}
              </div>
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
              {doc.lines.map((line, i) => {
                const choices = categories.filter(c => c.buildingId === line.buildingId);
                const cat = choices.find(c => c.id === line.categoryId);
                return (
                  <div key={i} className="grid items-start gap-2 rounded-lg bg-muted/30 p-3 sm:grid-cols-2 lg:grid-cols-[2fr_1fr_2fr_2fr_auto]">
                    <label>Libellé<Input value={line.description} onChange={e => changeLine(i, { description: e.target.value })} /></label>
                    <label>TTC (€)<Input inputMode="decimal" value={line.amount} onChange={e => changeLine(i, { amount: e.target.value })} /></label>
                    <label>Immeuble<select className={selectStyle} value={line.buildingId} onChange={e => changeLine(i, {
                      buildingId: e.target.value, categoryId: suggestCategory(categories, e.target.value, line.description),
                    })}><option value="">Choisir</option>{options}</select></label>
                    <div><label>Catégorie<select className={selectStyle} value={line.categoryId} onChange={e => changeLine(i, { categoryId: e.target.value })}>
                      <option value="">Choisir</option>{choices.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select></label>
                      {cat && <p className="mt-1 text-xs text-muted-foreground">{cat.rate === 0 ? "Propriétaire" : `${methods[cat.method]} · ${formatCurrency(cents(line.amount) * cat.rate / 100)} récupérables avant prorata`}</p>}
                      {line.buildingId && !choices.length && <div className="text-xs text-primary">
                        <Link target="_blank" href={`/charges/categories/nouvelle?buildingId=${line.buildingId}`}>Créer une catégorie</Link>
                        <button className="ml-2 underline" onClick={() => router.refresh()}>Actualiser</button>
                      </div>}
                    </div>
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
        <Button onClick={save} disabled={!ready.length || !!busy}>Importer la sélection ({ready.length}) · {formatCurrency(ready.reduce((s, r) => s + cents(r.doc.total), 0) / 100)}</Button>
      </div>}
    </div>
  );
}
