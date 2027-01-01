"use client";

import { useState } from "react";
import { formatCurrency } from "@/lib/utils";
import { fromCents } from "@/lib/money-cents";
import { budget, dateLabel, plan, shift, sum, type Item } from "./agenda";

const money = (n: number) => formatCurrency(fromCents(n));
const field = "block min-h-11 w-full min-w-0 rounded-lg border bg-background px-2 text-base";
const button = "min-h-11 rounded-lg border px-3 font-medium text-primary hover:bg-muted";
const normalize = (s: string) => s.normalize("NFD").replace(/\p{M}/gu,"").toLowerCase().trim();

export function DueCalendar({items,today}: {items: Item[]; today:string}) {
  const [until,setUntil] = useState(shift(today,6));
  const [raw,setRaw] = useState("");
  const [query,setQuery] = useState("");
  const [period,setPeriod] = useState("all");
  const [kind,setKind] = useState("");
  const [limit,setLimit] = useState(8);
  const next = items.find(x => x.day > today)?.day;
  const before = items.filter(x => x.day && x.day < today);
  const now = items.filter(x => x.day === today);
  const amount = budget(raw);
  const valid = until.length === 10 && until >= today;
  const {total,first,missing} = plan(items,until,amount);
  const term = normalize(query);
  const week = shift(today,6), month = shift(today,29);
  const shown = items.filter(x => {
    if ((kind && kind !== x.kind) || !normalize(x.ref).includes(term)) return false;
    switch(period) {
      case "past": return x.day && x.day < today;
      case "today": return x.day === today;
      case "week": return x.day >= today && x.day <= week;
      case "month": return x.day >= today && x.day <= month;
      case "later": return x.day > month;
      default: return true;
    }
  });
  const reset = () => { setPeriod("all"); setKind(""); setQuery(""); setLimit(8); };
  return <section aria-label="Mes échéances" className="space-y-3 rounded-xl border bg-card p-4 text-sm shadow-sm [overflow-wrap:anywhere]">
    <h2 className="text-lg font-semibold">Mes échéances</h2>
    <p className="text-muted-foreground">Au {dateLabel(today)} · heure de Paris. Restes dus après règlements et avoirs pris en compte.</p>
    <dl className="grid gap-3 sm:grid-cols-3">
      {[
        ["Dates passées",money(sum(before))],
        ["Aujourd’hui",money(sum(now))],
        [next ? "Prochaine date · "+dateLabel(next) : "Dates futures", next ? money(sum(items.filter(x=>x.day===next))) : "Aucune connue"],
      ].map(([label,value]) => <div key={label} className="rounded-lg bg-muted p-3">
        <dt>{label}</dt><dd className="font-semibold tabular-nums">{value}</dd>
      </div>)}
    </dl>
    {missing>0 && <p role="alert">Date à vérifier pour {money(missing)}. Cette somme reste dans le montant dû et hors calcul par date.</p>}
    <details className="border-t">
      <summary className="cursor-pointer py-3 font-semibold">Combien prévoir ?</summary>
      <p>Toutes les factures ouvertes, dates passées incluses. Les filtres du détail ne changent pas ce calcul. Les prochaines factures non émises sont exclues.</p>
      <div className="my-3 grid gap-3 sm:grid-cols-2">
        <label className="min-w-0">Jusqu’au jour inclus<input className={field} type="date" min={today} value={until} onChange={e=>setUntil(e.target.value)} /></label>
        <label className="min-w-0">Budget disponible (€)<input className={field} inputMode="decimal" value={raw} onChange={e=>setRaw(e.target.value)} placeholder="Facultatif" aria-invalid={!!raw && amount===null} /></label>
      </div>
      <div role="status" className="rounded-lg bg-muted p-3">
        {!valid ? <p>Choisissez aujourd’hui ou une date future.</p> : <>
          <p>À prévoir au {dateLabel(until)} · <strong>{money(total)}</strong></p>
          {raw && (amount===null ? <p>Indiquez un montant positif ou nul, jusqu’à neuf chiffres et deux décimales.</p> :
            missing ? <p>Comparaison suspendue jusqu’à vérification des dates.</p> :
            first ? <p>Il manque {money(total-amount)}. Première échéance non couverte en totalité le {dateLabel(first)}.</p> :
            <p>Marge après ces échéances · {money(amount-total)}</p>)}
        </>}
      </div>
      <p className="my-2">Simulation temporaire, sans enregistrement ni paiement.</p>
      <button type="button" className={button} onClick={()=>{setRaw("");setUntil(shift(today,6));}}>Effacer la simulation</button>
    </details>
    <details className="border-t">
      <summary className="cursor-pointer py-3 font-semibold">Détail par facture</summary>
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="min-w-0">Période<span className="relative block"><select className={field+" appearance-none pr-7"} value={period} onChange={e=>{setPeriod(e.target.value); setLimit(8);}}>
          <option value="all">Toutes les dates</option><option value="past">Dates passées</option><option value="today">Aujourd’hui</option>
          <option value="week">7 jours dès aujourd’hui</option><option value="month">30 jours dès aujourd’hui</option><option value="later">Au-delà de 30 jours</option>
        </select><span aria-hidden="true" className="pointer-events-none absolute right-2 top-3">▾</span></span></label>
        <label className="min-w-0">Nature<span className="relative block"><select className={field+" appearance-none pr-7"} value={kind} onChange={e=>{setKind(e.target.value); setLimit(8);}}>
          <option value="">Toutes les natures</option>{Array.from(new Set(items.map(x=>x.kind))).map(k=><option key={k}>{k}</option>)}
        </select><span aria-hidden="true" className="pointer-events-none absolute right-2 top-3">▾</span></span></label>
        <label className="min-w-0">Numéro de facture<input type="search" className={field} value={query} onChange={e=>{setQuery(e.target.value); setLimit(8);}} /></label>
      </div>
      <div className="my-3 flex flex-wrap items-center justify-between gap-2">
        <p role="status">{shown.length ? "Sélection · "+shown.length+" sur "+items.length+" · "+money(sum(shown)) : "Aucune facture pour ces critères."}</p>
        <button type="button" className={button} onClick={reset}>Effacer les filtres</button>
      </div>
      <ul className="divide-y">{shown.slice(0,limit).map((x,i)=><li className="flex flex-wrap justify-between gap-2 py-3" key={i}>
        <div className="min-w-0"><strong>{x.ref}</strong><p>{x.kind} · {dateLabel(x.day)}</p></div>
        <span className="tabular-nums">{money(x.cents)}</span>
      </li>)}</ul>
      {shown.length>limit && <button type="button" className={button} onClick={()=>setLimit(limit+8)}>Voir la suite ({shown.length-limit})</button>}
    </details>
  </section>;
}
