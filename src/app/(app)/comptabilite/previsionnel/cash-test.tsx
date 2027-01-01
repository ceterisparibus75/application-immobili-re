"use client";

import { useState } from "react";
import { formatCurrency } from "@/lib/utils";
import { types, type Kind } from "@/lib/treasury/model";
import { minimumCents } from "./daily";
import { TouchSelect } from "./touch-select";
import { outlook } from "./outlook";

type Scenario = Parameters<typeof outlook>[1];
type Days = ReturnType<typeof outlook>["days"];
const date = (d: string) => d.split("-").reverse().join("/");
const money = (v: number) => formatCurrency(v / 100);
const field = "block w-full min-w-0 max-w-full rounded-md border bg-background px-2 text-base h-11";

export function trial(days: Days, floor: number, when: string, delta: number) {
  if (!days.length || days.some(d => d.balance === null)) return null;
  let room = Infinity;
  const margins = new Map<string, number>();
  for (const d of [...days].reverse()) {
    room = Math.min(room, d.balance! - floor);
    margins.set(d.day, room);
  }
  const capacity = margins.get(when);
  if (capacity === undefined) return null;
  const possible = delta < 0 ? days.find(d => d.day >= when && margins.get(d.day)! >= -delta)?.day : undefined;
  const spells: {start:string; end:string; gap:number; count:number}[] = [];
  let previous = false;
  const adjusted = days.map(d => {
    const balance = d.balance! + (d.day >= when ? delta : 0);
    if (balance < floor) {
      if (!previous) spells.push({start:d.day, end:d.day, gap:0, count:0});
      const spell = spells[spells.length - 1];
      spell.count++;
      spell.end = d.day;
      spell.gap = Math.max(spell.gap, floor - balance);
    }
    previous = balance < floor;
    return { day:d.day, balance, change:d.day === when ? delta : 0 };
  });
  const weeks = [];
  const categories = new Map<Kind,{income:number; expense:number}>();
  for (let i=0; i<days.length; i+=7) {
    const block=days.slice(i,i+7);
    let income=0, expense=0;
    for (const d of block) {
      for (const r of d.entries) {
        const part=categories.get(r.kind) ?? {income:0,expense:0};
        if (r.amount>0) { income+=r.amount; part.income+=r.amount; }
        else { expense-=r.amount; part.expense-=r.amount; }
        categories.set(r.kind, part);
      }
      if (d.day===when) { income+=Math.max(0,delta); expense+=Math.max(0,-delta); }
    }
    const last=adjusted[i+block.length-1];
    weeks.push({start:block[0].day,end:last.day,income,expense,balance:last.balance});
  }
  const lowest=adjusted.reduce((a,b)=>a.balance<=b.balance?a:b);
  return {capacity, possible, adjusted, spells, weeks, categories:[...categories], lowest,
    gap:Math.max(0,floor-lowest.balance), final:adjusted[adjusted.length-1].balance};
}

export function CashTest({ today, report, alt, stress }: {
  today:string; report:Scenario; alt:Scenario; stress:boolean;
}) {
  const [amount,setAmount]=useState("");
  const [floor,setFloor]=useState("");
  const [direction,setDirection]=useState("out");
  const [when,setWhen]=useState(today);
  const a=minimumCents(amount), f=minimumCents(floor);
  const days=outlook(today,report).days;
  const delta=(a ?? 0)*(direction==="out"?-1:1);
  const current=trial(days,f ?? 0,when,delta);
  const other=trial(outlook(today,alt).days,f ?? 0,when,delta);
  const scenarios=stress?[other,current]:[current,other];
  return <details className="min-w-0 rounded-xl border px-4 text-sm [overflow-wrap:anywhere]">
    <summary className="cursor-pointer py-4 font-semibold">Tester un mouvement et un solde minimum sur 30 jours</summary>
    {!current || !other ? <p className="pb-4">Sélectionnez un périmètre avec un solde connu pour simuler.</p> :
    <section aria-label="Test de trésorerie" className="space-y-3 pb-4">
      <p>Essai temporaire sur les deux scénarios, sans enregistrement ni ordre bancaire. Le minimum choisi est indépendant de la réserve cible. Les montants restent indicatifs si le prévisionnel est incomplet.</p>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label className="grid min-w-0 gap-1">Minimum à garder (€)
          <input className={field} inputMode="decimal" maxLength={14} placeholder="0,00" value={floor} aria-invalid={f===null} onChange={e=>setFloor(e.target.value)}/>
        </label>
        <label className="grid min-w-0 gap-1">Mouvement simulé
          <TouchSelect aria-label="Mouvement simulé" className={field} value={direction} onChange={e=>setDirection(e.target.value)}>
            <option value="out">Dépense</option><option value="in">Encaissement</option>
          </TouchSelect>
        </label>
        <label className="grid min-w-0 gap-1">Montant à tester (€)
          <input className={field} inputMode="decimal" maxLength={14} placeholder="0,00" value={amount} aria-invalid={a===null} onChange={e=>setAmount(e.target.value)} />
        </label>
        <label className="grid min-w-0 gap-1">Date de l’essai
          <TouchSelect aria-label="Date de l’essai" className={field} value={when} onChange={e=>setWhen(e.target.value)}>
            {days.map(d=><option key={d.day} value={d.day}>{date(d.day)}</option>)}
          </TouchSelect>
        </label>
      </div>
      <button type="button" className="min-h-11 text-primary underline" onClick={()=>{setAmount("");setFloor("");setDirection("out");setWhen(today);}}>Effacer cet essai</button>
      {a===null || f===null ? <p role="alert">Montants positifs ou nuls, deux décimales au maximum.</p> : <>
        <div className="grid gap-3 sm:grid-cols-2" aria-live="polite">
          {scenarios.map((s,i)=>s && <div key={i} className="space-y-1 rounded-lg bg-muted/50 p-3">
            <h3 className="font-semibold">{i ? "Dégradé" : "Base"}</h3>
            <p>Minimum après essai · {money(s.lowest.balance)} le {date(s.lowest.day)}</p>
            <p>Manque maximal sur 30 jours · {money(s.gap)}</p>
            <p>Clôture à 30 jours · {money(s.final)}</p>
            <p>Avant essai, du {date(when)} à la fin · {s.capacity<0 ? "minimum déjà franchi de "+money(-s.capacity) : "marge de dépense "+money(s.capacity)}</p>
            {delta<0 && <p>Première date compatible · {s.possible ? date(s.possible) : "aucune sur la période"}</p>}
          </div>)}
        </div>
        <p>Une date est compatible si toutes les clôtures à partir de cette date respectent le minimum après la dépense. Les jours antérieurs restent à contrôler.</p>
        <p className="font-medium">Détail du scénario {stress?"dégradé":"de base"} après essai</p>
        {current.spells.length ? <ul className="max-h-48 overflow-auto">{current.spells.map(s=>
          <li key={s.start}>Du {date(s.start)} au {date(s.end)} · {s.count} j sous le seuil · manque maximal {money(s.gap)}</li>)}</ul> : <p>Aucune clôture sous le seuil.</p>}
        <details><summary className="cursor-pointer py-3">Budget par tranche de 7 jours</summary>
          {current.weeks.map(w=><p key={w.start} className="border-t py-2">{date(w.start)} au {date(w.end)} · Entrées {money(w.income)} · Sorties {money(w.expense)} · Clôture {money(w.balance)}</p>)}
        </details>
        <details><summary className="cursor-pointer py-3">Répartition par nature</summary>
          {current.categories.map(([k,v])=><p key={k}>{types[k]} · Entrées {money(v.income)} · Sorties {money(v.expense)}</p>)}
          <p>Essai ponctuel · {money(delta)}</p>
        </details>
        <details><summary className="cursor-pointer py-3">Comparer chaque journée</summary>
          <ol className="max-h-72 overflow-auto">{current.adjusted.map((d,i)=><li className="border-t py-2" key={d.day}>
            {date(d.day)} · Base {money(scenarios[0]!.adjusted[i].balance)} · Dégradé {money(scenarios[1]!.adjusted[i].balance)} · Écart {money(scenarios[1]!.adjusted[i].balance-scenarios[0]!.adjusted[i].balance)}
          </li>)}</ol>
        </details>
      </>}
    </section>}
  </details>;
}
