"use client";

import { TouchSelect } from "./touch-select";
import { useState } from "react";
import { shift, types, type Kind } from "@/lib/treasury/model";
import { formatCurrency } from "@/lib/utils";

type Flow = { day: string; amount: number; label: string; company: string; account?: string; kind: Kind };
type Scenario = { initial: number | null; future: Flow[] };
const date = (d: string) => d.split("-").reverse().join("/");
const money = (n: number | null) => n === null ? "Inconnu" : formatCurrency(n / 100);

export function outlook(today: string, scenario: Scenario) {
  const end = shift(today, 30);
  const flows = scenario.future.filter(r => r.day >= today && r.day < end);
  const byDay = new Map<string, Flow[]>();
  for (const flow of flows) {
    const group = byDay.get(flow.day) ?? [];
    group.push(flow);
    byDay.set(flow.day, group);
  }
  let balance = scenario.initial;
  const days = Array.from({ length: 30 }, (_, i) => {
    const day = shift(today, i);
    const entries = byDay.get(day) ?? [];
    const opening = balance;
    const net = entries.reduce((sum,r) => sum + r.amount, 0);
    if (balance !== null) balance += net;
    return { day, opening, net, balance, entries };
  });
  const negative = days.filter(d => d.balance !== null && d.balance < 0);
  const first = negative[0];
  const recovery = first && days.find(d => d.day > first.day && d.balance !== null && d.balance >= 0);
  const low = scenario.initial === null ? null : days.reduce((a,b) => a.balance! <= b.balance! ? a : b);
  const largest = flows.filter(r => r.amount < 0).sort((a,b) => a.amount - b.amount).slice(0,3);
  return { days, negative: scenario.initial === null ? null : negative.length, first, recovery, low, largest };
}

export function Outlook({ today, report, alt, stress, company, account }: {
  today: string; report: Scenario; alt: Scenario; stress: boolean;
  company: (id: string) => string; account: (id?: string) => string;
}) {
  const current = outlook(today, report);
  const other = outlook(today, alt);
  const [picked, setPicked] = useState("");
  const focus = current.days.find(d => d.day === picked) ?? current.low ?? current.days[0];
  const point = (s: typeof current) => s.low ? money(s.low.balance) + " le " + date(s.low.day) : "Inconnu";
  const label = (r: Flow) => <span className="min-w-0">{types[r.kind]} · {r.label}
    <span className="block text-xs text-muted-foreground">{company(r.company)} · {account(r.account)}</span></span>;
  return (
    <section aria-label="Prévision à 30 jours" className="min-w-0 space-y-3 rounded-xl border p-4 text-sm [overflow-wrap:anywhere]">
      <h2 className="font-semibold">Prévision à 30 jours · {stress ? "Dégradé" : "Base"}</h2>
      <p>Soldes en fin de journée, aujourd’hui inclus. Les dates intègrent le scénario et le report des retards.</p>
      {current.low ? <>
        <div className="grid gap-2 sm:grid-cols-2">
          {[6,29].map(i => <p className="rounded-lg bg-muted/50 p-3" key={i}>
            Après {i+1} jours · {date(current.days[i].day)}
            <strong className="block text-lg tabular-nums">{money(current.days[i].balance)}</strong>
          </p>)}
        </div>
        <p>{current.first
          ? current.negative + " jour(s) en négatif sur 30 · dès le " + date(current.first.day) +
            (current.recovery ? " · premier retour à zéro ou plus le " + date(current.recovery.day) : " · aucun retour à zéro prévu dans ces 30 jours")
          : "Aucune clôture négative prévue sur 30 jours."}</p>
        <p>Minimum de base · {point(stress ? other : current)}<br/>Minimum dégradé · {point(stress ? current : other)}</p>
      </> : <p>Solde indisponible sur ce périmètre. Seuls les mouvements prévus sont présentés.</p>}
      <details>
        <summary className="cursor-pointer py-3 font-medium">Les trois plus grosses sorties prévues</summary>
        <p>Par mouvement, avant compensation avec les entrées. Choisir une date pour consulter le détail.</p>
        {current.largest.length ? current.largest.map((r,i) => (
          <button type="button" className="flex min-h-11 w-full flex-wrap justify-between gap-2 border-b py-2 text-left" key={i}
            onClick={() => setPicked(r.day)}>
            {label(r)}<span className="text-primary underline">{date(r.day)} · {money(r.amount)}</span>
          </button>
        )) : <p>Aucune sortie prévue dans la période.</p>}
      </details>
      <label className="flex flex-wrap items-center gap-2">Journée à examiner
        <TouchSelect className="min-h-11 max-w-full rounded-md border bg-background px-2 text-base" value={focus.day} onChange={e => setPicked(e.target.value)}>
          {current.days.map(d => <option key={d.day} value={d.day}>{date(d.day)}</option>)}
        </TouchSelect>
      </label>
      <div aria-live="polite" className="space-y-2">
        {focus.opening !== null && <p>Ouverture · {money(focus.opening)}</p>}
        {focus.entries.length ? <ul className="max-h-60 divide-y overflow-auto">
          {focus.entries.map((r,i) => <li className="flex flex-wrap justify-between gap-2 py-2" key={i}>{label(r)}<strong>{money(r.amount)}</strong></li>)}
        </ul> : <p>Aucun mouvement prévu ce jour.</p>}
        <p>Flux net · {money(focus.net)}{focus.balance !== null && <strong> · Clôture {money(focus.balance)}</strong>}</p>
      </div>
    </section>
  );
}
