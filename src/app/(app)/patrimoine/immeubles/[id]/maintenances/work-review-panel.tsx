"use client";

import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { display } from "./schedule";
import { monthlyCosts, costBound, describeWork, reviewTotals, type Work } from "./work-review";

const currency = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" });
const euros = (cents: number) => currency.format(cents / 100);
const field = "block w-full rounded-md border bg-background p-2 text-sm";
const normalize = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const initial = { query: "", minimum: "", maximum: "", provider: "", stage: "", order: "", year: "", lot: "", mode: "" };

export function WorkReviewPanel({ jobs, today, canRead }: { jobs: Work[]; today: string; canRead: boolean }) {
  const [filters, setFilters] = useState(initial);
  const [limit, setLimit] = useState(30);
  function change(patch: Partial<typeof initial>) {
    setFilters(current => ({ ...current, ...patch }));
    setLimit(30);
  }
  const rows = useMemo(() => describeWork(jobs, today), [jobs, today]);
  const providers = new Map<string, string>();
  if (canRead) for (const job of jobs) {
    if (job.provider) providers.set(job.provider.id, job.provider.name);
  }
  const labels = new Map([...providers].sort((a, b) => a[1].localeCompare(b[1], "fr") || a[0].localeCompare(b[0]))
    .map(([id, name], index) => [id, name + " · fiche " + (index + 1)]));
  const lots = new Map(jobs.map(j => [j.lot?.id ?? "building", j.lot?.number ?? "Tout l’immeuble"]));
  const years = [...new Set(rows.map(r => r.year))].sort().reverse();
  const min = costBound(filters.minimum);
  const max = costBound(filters.maximum);
  const invalid = min === null || max === null || (min !== undefined && max !== undefined && min > max);
  const words = normalize(filters.query).split(/\s+/).filter(Boolean);
  const selected = rows.filter(r =>
    !invalid &&
    (min === undefined || (r.amount !== null && r.amount >= min)) &&
    (max === undefined || (r.amount !== null && r.amount <= max)) &&
    words.every(word => normalize(r.job.title).includes(word)) &&
    (!canRead || !filters.provider || filters.provider === r.job.provider?.id) &&
    (!filters.stage ||
      (filters.stage === "planned" && !r.job.done) ||
      (filters.stage === "done" && r.job.done && r.job.done <= today) ||
      (filters.stage === "check" && r.job.done && r.job.done <= today && !r.job.isPaid &&
        r.amount !== null && r.amount > 0)) &&
    (!filters.year || filters.year === r.year) &&
    (!filters.lot || filters.lot === (r.job.lot?.id ?? "building")) &&
    (!filters.mode || (filters.mode === "issues" ? r.issues.length > 0 : r.sameDay > 1))
  ).sort((a, b) => {
    if (filters.order && a.amount !== b.amount) {
      if (a.amount === null) return 1;
      if (b.amount === null) return -1;
      return filters.order === "high" ? b.amount - a.amount : a.amount - b.amount;
    }
    return (a.date ?? "z").localeCompare(b.date ?? "z");
  });
  const { amounts, missing, incomplete, overlapping } = reviewTotals(selected);
  if (!jobs.length) return null;
  return <details className="rounded-xl border bg-card p-4">
    <summary className="cursor-pointer font-semibold">Coûts et points à vérifier</summary>
    <div className="mt-4 space-y-4 text-sm">
      <p>Année de réalisation ou, à défaut, année prévue. Ce relevé inclut les estimations.
        Un montant sans mention de règlement ne prouve pas une dette.</p>
      <div className="grid gap-3 sm:grid-cols-3">
        <label>Rechercher une intervention
          <input type="search" autoComplete="off" className={field} value={filters.query} onChange={e => change({ query: e.target.value })} />
        </label>
        <label>Coût minimum TTC (€)
          <input inputMode="decimal" className={field} value={filters.minimum} onChange={e => change({ minimum: e.target.value })} />
        </label>
        <label>Coût maximum TTC (€)
          <input inputMode="decimal" className={field} value={filters.maximum} onChange={e => change({ maximum: e.target.value })} />
        </label>
        <label>Année
          <select className={field} value={filters.year} onChange={e => change({ year: e.target.value })}>
            <option value="">Toutes les années</option>
            {years.map(y => <option key={y} value={y}>{y === "undated" ? "Sans date" : y}</option>)}
          </select>
        </label>
        <label>Périmètre
          <select className={field} value={filters.lot} onChange={e => change({ lot: e.target.value })}>
            <option value="">Tous les lots et l’immeuble</option>
            {[...lots].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
        {canRead && <label>Prestataire
          <select className={field} value={filters.provider} onChange={e => change({ provider: e.target.value })}>
            <option value="">Tous les prestataires et les interventions sans contact</option>
            {[...labels].map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </label>}
        <label>Avancement
          <select className={field} value={filters.stage} onChange={e => change({ stage: e.target.value })}>
            <option value="">Tous les stades</option>
            <option value="planned">Sans réalisation saisie</option>
            <option value="done">Réalisées à ce jour</option>
            <option value="check">Réalisées avec règlement à vérifier</option>
          </select>
        </label>
        <label>Ordre des coûts
          <select className={field} value={filters.order} onChange={e => change({ order: e.target.value })}>
            <option value="">Par date</option>
            <option value="high">Coût décroissant</option>
            <option value="low">Coût croissant</option>
          </select>
        </label>
        <label>Contrôle
          <select className={field} value={filters.mode} onChange={e => change({ mode: e.target.value })}>
            <option value="">Toutes les interventions</option>
            <option value="issues">Dossiers à vérifier</option>
            {canRead && <option value="visits">Passages le même jour</option>}
          </select>
        </label>
      </div>
      {invalid ? <p role="alert">Vérifiez les bornes, positives ou nulles, dans l’ordre et avec deux décimales au plus.</p>
        : (min !== undefined || max !== undefined) && <p>Les coûts inconnus sont exclus dès qu’une borne est renseignée.</p>}
      {filters.stage === "check" && <p>Uniquement les réalisations jusqu’à ce jour avec coût positif connu et sans mention de règlement. Vérifiez les justificatifs.</p>}
      <div role="status" className="space-y-2">
        <p>{selected.length} intervention(s) · {incomplete} à vérifier{canRead && <> · {overlapping} avec passages le même jour</>}</p>
        {selected.length > missing && (amounts ? <dl className="grid gap-2 sm:grid-cols-3">
          {([["Coût connu TTC", amounts.total], ["Marqué payé", amounts.paid], ["Non marqué payé", amounts.unmarked]] as const)
            .map(([label, amount]) => <div key={label} className="rounded-lg bg-muted p-3">
              <dt>{label}</dt><dd className="text-lg font-semibold tabular-nums">{euros(amount)}</dd>
            </div>)}
        </dl> : <p>Total hors limite de calcul au centime.</p>)}
        {missing > 0 && missing === selected.length && <p>Aucun montant exploitable pour cette sélection.</p>}
        {missing > 0 && missing < selected.length && <p className="font-medium">Total partiel · {missing} montant(s) manquant(s) ou invalide(s) exclu(s).</p>}
      </div>
      {selected.length > 0 && <details>
        <summary className="cursor-pointer font-medium">Coûts par mois pour cette sélection</summary>
        <p>Chaque intervention figure une fois, au mois de réalisation saisi ou, à défaut, au mois prévu.</p>
        {monthlyCosts(selected).map(row => <p key={row.month}>
          {row.month === "undated" ? "Sans date" : row.month.split("-").reverse().join("/")} · {row.count} intervention(s) · {" "}
          {row.count === row.missing ? "Coût inconnu" : row.amounts ? euros(row.amounts.total) : "Hors limite"}
          {row.missing > 0 && " · " + row.missing + " sans coût exploitable"}
        </p>)}
      </details>}
      {canRead && overlapping > 0 && <p>Le même prestataire a plusieurs passages prévus ce jour dans cet immeuble, tous lots confondus.
        Vérifiez les horaires avant de conclure à un conflit.</p>}
      <Button type="button" variant="outline" onClick={() => change(initial)}>Réinitialiser la sélection</Button>
      <ul className="divide-y">{selected.slice(0, limit).map(({ job, date, issues, sameDay, amount }) =>
        <li key={job.id} className="py-2">
          <div className="flex flex-wrap justify-between gap-2">
            <strong>{job.title} · {job.lot?.number ?? "Tout l’immeuble"}</strong>
            <span>{amount === null ? "Montant inconnu" : euros(amount)} · {job.isPaid ? "Marqué payé" : "Non marqué payé"}</span>
          </div>
          <p>{job.done ? "Réalisation saisie" : "Prévision"} · {display(date)}{canRead && job.provider && <> · {labels.get(job.provider.id)}</>}</p>
          {issues.length > 0 && <p className="font-medium">{issues.join(" · ")}</p>}
          {canRead && sameDay > 1 && <p>{sameDay} passages ce jour pour ce prestataire</p>}
        </li>)}</ul>
      {selected.length > limit && <Button type="button" onClick={() => setLimit(n => n + 30)}>Afficher la suite des coûts</Button>}
    </div>
  </details>;
}
