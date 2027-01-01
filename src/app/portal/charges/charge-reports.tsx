"use client";

import { useRef, useState } from "react";
import { formatCurrency } from "@/lib/utils";
import { defaults, priorReport, selectReports, summary, type Report } from "./report-view";

const money = (value: number) => formatCurrency(value / 100);
const signed = (value: number) => (value > 0 ? "+" : "") + money(value);
const day = (date: string) => date.split("-").reverse().join("/");
const period = (r: Report) => day(r.start) + " – " + day(r.end);
const days = (r: Report) => (Date.parse(r.end) - Date.parse(r.start)) / 86400000 + 1;
const control = "min-h-11 w-full min-w-0 rounded-md border bg-background px-2";
const metrics = [["charges", "Votre part"], ["provisions", "Provisions appelées"], ["balance", "Solde"]] as const;

function Comparison({ current, previous }: { current: Report; previous: Report }) {
  return <details className="rounded-lg border px-3">
    <summary className="cursor-pointer py-3 font-medium">Comparer avec l’exercice {previous.year}</summary>
    <p>Dernier exercice antérieur disponible pour ce bail, indépendamment des filtres. Les durées indiquées couvrent les décomptes, sans déduire les jours d’inoccupation.</p>
    <p>{previous.year} · {period(previous)} ({days(previous)} jours)</p>
    <p>{current.year} · {period(current)} ({days(current)} jours)</p>
    {current.year - previous.year > 1 && <p className="font-medium">Exercices non consécutifs.</p>}
    {days(current) !== days(previous) && <p className="font-medium">Durées différentes. Les écarts ne sont pas annualisés.</p>}
    <dl className="divide-y">
      {metrics.map(([key, title]) => <div key={key} className="py-2">
        <dt>{title}</dt>
        <dd className="tabular-nums">{money(previous[key])} → {money(current[key])}
          <strong className="block">Écart de {signed(current[key] - previous[key])}</strong>
        </dd>
      </div>)}
    </dl>
  </details>;
}

function Statement({ report: r, previous }: { report: Report; previous?: Report }) {
  const [sort, setSort] = useState(false);
  const lines = sort ? r.lines?.slice().sort((a,b) => b.share - a.share) : r.lines;
  const title = r.balance > 0 ? "Complément calculé" : r.balance < 0 ? "Solde en votre faveur" : "Solde nul";
  return <article className="space-y-4 rounded-xl border bg-card p-4">
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <h3 className="text-base font-semibold">{r.building} · Lot {r.lot}</h3>
        <p>{r.company} · Repère de bail {r.group}</p>
        <p className="text-muted-foreground">{period(r)}</p>
      </div>
      <div className="rounded-lg bg-muted px-3 py-2">
        <p>{title}</p>
        <strong className="text-lg tabular-nums">{signed(r.balance)}</strong>
      </div>
    </header>
    <dl className="grid gap-3 sm:grid-cols-2">
      {metrics.slice(0, 2).map(([key, label]) => <div key={key}>
        <dt className="text-muted-foreground">{label}</dt><dd className="font-semibold tabular-nums">{money(r[key])}</dd>
      </div>)}
    </dl>
    <p className="border-l-2 border-primary pl-3">
      {r.charges - r.provisions === r.balance
        ? <>Votre part moins les provisions appelées<br />{money(r.charges)} − ({money(r.provisions)}) = {money(r.balance)}</>
        : "Les montants affichés ne permettent pas de retrouver le solde du décompte. Demandez une vérification au gestionnaire."}
    </p>
    <p>Solde avant TVA éventuelle, hors suivi des règlements.</p>
    {lines?.length ? <div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="font-semibold">Détail par poste ({lines.length})</h4>
        {lines.length > 1 && <button className="min-h-11 underline" onClick={() => setSort(!sort)}>
          {sort ? "Ordre du décompte" : "Parts décroissantes"}
        </button>}
      </div>
      <ul className="divide-y">{lines.map((l,i) => <li key={i} className="flex flex-wrap justify-between gap-2 py-2">
        <div className="min-w-0"><p>{l.name}</p><p className="text-xs text-muted-foreground">
          {l.method} · {l.rate === null ? "Taux non renseigné" : l.rate.toLocaleString("fr-FR", { maximumFractionDigits: 15 }) + " %"}
        </p></div>
        <span className="font-medium tabular-nums">{money(l.share)}</span>
      </li>)}</ul>
    </div> : <p>Détail par poste indisponible. Le montant du décompte reste affiché.</p>}
    {previous && <Comparison current={r} previous={previous} />}
    <p className="text-xs leading-relaxed text-muted-foreground">{r.notice}</p>
  </article>;
}

export function ChargeReports({ reports }: { reports: Report[] }) {
  const [filters, setFilters] = useState(defaults);
  const search = useRef<HTMLInputElement>(null);
  const active = [filters.year, filters.group, filters.sign, filters.method].filter(Boolean).length;
  const selected = selectReports(reports, filters);
  const totals = summary(selected);
  const groups = new Map(reports.map(r => [r.group, r]));
  const methods = Array.from(new Set(reports.flatMap(r => r.lines?.map(l => l.method) ?? []))).sort();
  const years = Array.from(new Set(reports.map(r => r.year))).sort((a,b) => b-a);
  function filter(key: keyof typeof defaults, label: string, values: string[][]) {
    return <label className="grid min-w-0 gap-1">{label}
      <select aria-label={label} className={control} value={filters[key]} onChange={e => setFilters({ ...filters, [key]: e.target.value })}>
        {values.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select>
    </label>;
  }
  return <div className="min-w-0 space-y-5 text-sm [overflow-wrap:anywhere]">
    <section aria-label="Recherche des décomptes" className="space-y-3 rounded-xl border bg-card p-4">
      <label className="grid gap-1">Rechercher un décompte
        <input ref={search} type="search" autoComplete="off" maxLength={120} className={control}
          placeholder="Immeuble, lot, société, poste…" value={filters.query}
          onChange={e => setFilters({ ...filters, query: e.target.value })}
          onKeyDown={e => { if (e.key === "Escape") setFilters({ ...filters, query: "" }); }} />
      </label>
      <details>
        <summary className="min-h-11 cursor-pointer py-3 font-medium">
          Filtres et tri{active > 0 ? " · " + active + (active === 1 ? " filtre actif" : " filtres actifs") : ""}
          {filters.order === "asc" ? " · Anciens en premier" : ""}
        </summary>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {filter("year", "Exercice", [["", "Tous les exercices"], ...years.map(y => [String(y), String(y)])])}
          {filter("group", "Bail", [["", "Tous les baux"], ...Array.from(groups, ([id,r]) =>
            [String(id), "Repère " + id + " · " + r.building + " · Lot " + r.lot])])}
          {filter("sign", "Solde", [["", "Tous les soldes"], ["1", "Complément calculé"], ["-1", "En votre faveur"], ["0", "Solde nul"]])}
          {filter("method", "Clé de répartition", [["", "Toutes les clés"], ...methods.map(m => [m,m])])}
          {filter("order", "Ordre", [["desc", "Plus récents en premier"], ["asc", "Plus anciens en premier"]])}
        </div>
      </details>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p role="status">{selected.length ? "Décomptes affichés · " + selected.length + " sur " + reports.length : "Aucun décompte ne correspond à ces critères."}</p>
        <button className="min-h-11 underline" onClick={() => { setFilters(defaults); search.current?.focus(); }}>Réinitialiser</button>
      </div>
    </section>
    {selected.length > 0 && <section className="space-y-3 rounded-xl bg-muted p-4">
      <h2 className="font-semibold">Totaux des décomptes affichés</h2>
      <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {([["Parts locatives", totals.charges], ["Provisions appelées", totals.provisions], ["Compléments calculés", totals.positive],
          ["Soldes en votre faveur", totals.credits]] as const).map(([label, amount]) =>
          <div key={label}><dt>{label}</dt><dd className="text-base font-semibold tabular-nums">{money(amount)}</dd></div>)}
      </dl>
      <p>Chaque décompte est compté en entier, même si un seul poste correspond. Les soldes ne se compensent pas ici et ne tiennent pas compte des règlements ni de la TVA éventuelle.</p>
    </section>}
    {selected.map((r,i) => <div key={r.group + "-" + r.year} className="space-y-3">
      {selected[i-1]?.year !== r.year && <h2 className="text-lg font-semibold">Exercice {r.year}</h2>}
      <Statement report={r} previous={priorReport(reports,r)} />
    </div>)}
  </div>;
}
