"use client";

import { LoanCoverPanel } from "./loan-cover-panel";
import { calendar, monthKey, type Instalment } from "./loan-calendar";
import { TouchSelect } from "../comptabilite/previsionnel/touch-select";
import { useState } from "react";
import Link from "next/link";
import type { loanAgenda } from "@/lib/loan-agenda";
import { formatCurrency } from "@/lib/utils";

type Loan = {
  id: string; label: string; lender: string; hasLines: boolean; missing: boolean;
  dates?: Instalment[]; maturity?: string;
  item?: ReturnType<typeof loanAgenda>; issues: string[];
};
const money = (cents: number) => formatCurrency(cents / 100);
const normalize = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase();
const field = "w-full min-w-0 min-h-11 truncate rounded-md border bg-background px-2 text-base";
const review = (l: Loan) => l.missing || l.issues.length > 0;
const known = (l: Loan) => !l.missing && !!l.item;

const dayLabel = (iso:string) => iso.split("-").reverse().join("/");
export function LoanQueue({ loans, today }: { loans: Loan[]; today:string }) {
  const [months,setMonths]=useState(12);
  const lastMonth=monthKey(today,months-1);
  const seventh=new Date(Date.parse(today)+6*86400000).toISOString().slice(0,10);
  const [query, setQuery] = useState("");
  const [lender, setLender] = useState("");
  const [task, setTask] = useState("all");
  const [sort, setSort] = useState("priority");
  const term = normalize(query);
  const rows = loans.filter(l => {
    if (lender && lender !== l.lender) return false;
    if (term && !normalize(l.label + " " + l.lender).includes(term)) return false;
    if (task === "seven") return known(l) && !!l.item?.next && l.item.next.day<=seventh;
    if (task === "insurance") return known(l) && !!l.item?.next && l.item.next.insurance === l.item.next.cents;
    if (task === "ending") return !!l.maturity && l.maturity>=today && l.maturity.slice(0,7)<=lastMonth;
    if (task === "review") return review(l);
    if (task === "missing") return !l.hasLines;
    if (task === "past") return known(l) && !!l.item?.past;
    if (task === "month") return known(l) && !!l.item?.upcoming;
    if (task === "partial") return known(l) && !!l.item?.next?.partial;
    return true;
  });
  const nextDay = (l: Loan) => known(l) ? l.item?.next?.day ?? "z" : "z";
  const amount = (l: Loan) => known(l) ? l.item!.upcoming : -1;
  if (sort === "date") rows.sort((a,b) => nextDay(a).localeCompare(nextDay(b)));
  if (sort === "amount") rows.sort((a,b) => amount(b) - amount(a));
  if (sort === "oldest") rows.sort((a,b)=>(a.item?.oldest ?? "z").localeCompare(b.item?.oldest ?? "z"));
  if (sort === "end") rows.sort((a,b)=>(a.maturity ?? "z").localeCompare(b.maturity ?? "z"));
  const usable = rows.filter(known);
  const forecast = calendar(usable,today,months);
  const subtotal = (key: "past" | "upcoming") => usable.length
    ? money(usable.reduce((s,l) => s + l.item![key], 0)) : "Indisponible";
  const flagged = rows.filter(review).length;
  return (
    <div role="region" aria-label="Sélection des emprunts" className="min-w-0 space-y-3">
      <div className="grid min-w-0 gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <input type="search" className={field} aria-label="Chercher un prêt" placeholder="Prêt ou prêteur" value={query} onChange={e => setQuery(e.target.value)} />
        <TouchSelect className={field} aria-label="Prêteur" value={lender} onChange={e => setLender(e.target.value)}>
          <option value="">Tous les prêteurs</option>
          {[...new Set(loans.map(l => l.lender))].sort().map(name => <option key={name}>{name}</option>)}
        </TouchSelect>
        <TouchSelect className={field} aria-label="Prêts à traiter" value={task} onChange={e => setTask(e.target.value)}>
          <option value="all">Tous les prêts actifs</option>
          <option value="seven">7 jours, aujourd’hui inclus</option>
          <option value="insurance">Assurance seule à la prochaine date</option>
          <option value="ending">Fin de contrat sur la période</option>
          <option value="review">Tableaux à vérifier</option>
          <option value="missing">Sans échéancier</option>
          <option value="past">Dates passées à vérifier</option>
          <option value="month">À prévoir sur 30 jours</option>
          <option value="partial">Prochaine date partielle</option>
        </TouchSelect>
        <TouchSelect className={field} aria-label="Classement des prêts" value={sort} onChange={e => setSort(e.target.value)}>
          <option value="oldest">Plus ancienne date à vérifier</option>
          <option value="end">Fin du contrat</option>
          <option value="priority">Priorités</option>
          <option value="date">Prochaine date</option>
          <option value="amount">Montant sur 30 jours ↓</option>
        </TouchSelect>
      </div>
      <button type="button" className="min-h-11 text-sm text-primary underline" onClick={() => {
        setMonths(12); setQuery(""); setLender(""); setTask("all"); setSort("priority");
      }}>Afficher tous les prêts actifs</button>
      <div aria-live="polite" className="rounded-lg bg-muted/50 p-3 text-sm [overflow-wrap:anywhere]">
        {rows.length ? <>
          <p>{rows.length} sur {loans.length} · Lignes connues de {usable.length} prêt(s)</p>
          <p>Sur 30 jours · <strong>{subtotal("upcoming")}</strong> · Dates passées · <strong>{subtotal("past")}</strong></p>
          {flagged > 0 && <p className="text-warning">Sélection provisoire · {flagged} tableau(x) à vérifier. Les données manquantes ne sont pas chiffrées.</p>}
        </> : "Aucun prêt pour ces critères."}
      </div>
      <details className="min-w-0 rounded-lg border px-3 text-sm [overflow-wrap:anywhere]">
        <summary className="min-h-11 cursor-pointer py-3 font-semibold">Trésorerie des emprunts sur 13 semaines</summary>
        <LoanCoverPanel key={JSON.stringify([today,rows.map(l=>l.id).sort()])}
        today={today} selected={rows.length} known={usable.length} flagged={flagged}
        past={usable.reduce((n,l)=>n+l.item!.past,0)}
        rows={months === 12 ? forecast.dates : calendar(usable,today,12).dates} />
      </details>
      <div className="space-y-2 rounded-lg border p-3 text-sm [overflow-wrap:anywhere]">
        <label className="grid min-w-0 items-center gap-2 sm:grid-cols-2">Période du calendrier
          <TouchSelect aria-label="Période du calendrier" className={field} value={months} onChange={e=>setMonths(Number(e.target.value))}>
            <option value="1">Fin du mois</option>
            <option value="3">3 mois calendaires</option>
            <option value="12">12 mois calendaires</option>
          </TouchSelect>
        </label>
        <details>
          <summary className="cursor-pointer py-3 font-semibold">Calendrier des prêts sélectionnés</summary>
          <section aria-label="Calendrier des prêts" className="space-y-3">
            <p>Du {dayLabel(today)} à fin {dayLabel(lastMonth)} · hors dates passées et parts déjà pointées. Les mois sans ligne connue sont omis.</p>
            {flagged>0 && <p className="text-warning">Estimation provisoire sur les tableaux disponibles.</p>}
            {!rows.length ? <p>Sélection vide.</p> : !usable.length ? <p>Estimation impossible sans lignes exploitables.</p> : <>
              <p>Total connu · {money(forecast.total)}<br/>Capital {money(forecast.principal)} · Intérêts {money(forecast.interest)} · Assurance {money(forecast.insurance)}</p>
              {forecast.peak ? <>
                <p className="font-medium">Mois le plus chargé · {dayLabel(forecast.peak[0])} · {money(forecast.peak[1])}</p>
                <h3 className="font-medium">Par prêteur</h3>
                <ul className="max-h-52 overflow-auto">{forecast.lenders.map(([name,total])=><li key={name}>{name} · {money(total)}</li>)}</ul>
                <p>Ouvrir un mois pour examiner les dates et les prêts.</p>
                {forecast.monthly.map(([m,total])=><details key={m}>
                  <summary className="cursor-pointer border-t py-3">{dayLabel(m)} · {money(total)}</summary>
                  <ul className="max-h-72 divide-y overflow-auto">{forecast.dates.filter(d=>d.day.startsWith(m)).map(d=>
                    <li key={d.id+d.day} className="py-2">
                      <p>{dayLabel(d.day)} · {d.label} · {d.lender}</p>
                      <p>Capital {money(d.principal)} · Intérêts {money(d.interest)} · Assurance {money(d.insurance)}</p>
                      <strong>Reste {money(d.cents)}</strong>
                    </li>)}</ul>
                </details>)}
              </> : <p>Aucune part ouverte connue sur la période.</p>}
            </>}
          </section>
        </details>
      </div>
      {rows.map(loan => {
        const { item, issues } = loan;
        const next = item?.next;
        return (
                <Link key={loan.id} href={"/emprunts/" + loan.id}
                  className="flex flex-col gap-1 border-t py-2 text-sm hover:underline sm:flex-row sm:justify-between">
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                    <span className="font-medium">{loan.label} · {loan.lender || "Autre"}</span>
                    {loan.maturity && <span className="block text-xs text-muted-foreground">Fin du contrat · {dayLabel(loan.maturity)}</span>}
                    {loan.hasLines && !!issues?.length && (
                      <span className="block text-warning">À vérifier · {issues.join(". ")}</span>
                    )}
                  </span>
                  {loan.missing ? <span className="text-warning">Échéancier à vérifier</span> : (
                    <span className="flex min-w-0 flex-col gap-1 tabular-nums sm:text-right">
                      {!!item?.count && <span className="text-warning">
                        {item.count} passée{item.count > 1 ? "s" : ""} à vérifier · {money(item.past)}
                        {item.oldest && " · " + (item.count > 1 ? "plus ancienne le " : "le ") + item.oldest.split("-").reverse().join("/")}
                      </span>}
                      <span>{next ? next.day.split("-").reverse().join("/") + " · " +
                        (next.partial ? "reste " : "") + money(next.cents) : "Aucune échéance à venir non réglée"}</span>
                      {next && <span className="text-xs text-muted-foreground">
                        {[next.principal && "Capital " + money(next.principal),
                          next.interest && "Intérêts " + money(next.interest),
                          next.insurance && "Assurance " + money(next.insurance)].filter(Boolean).join(" · ")}
                      </span>}
                    </span>
                  )}
                </Link>
        );
      })}
    </div>
  );
}
