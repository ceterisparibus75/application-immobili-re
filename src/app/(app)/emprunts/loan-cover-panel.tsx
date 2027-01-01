"use client";

import { useState } from "react";
import { formatCurrency } from "@/lib/utils";
import { coverage, plusDays, readEuros, type Debit } from "./loan-cover";

const money = (c: number) => formatCurrency(c / 100);
const date = (d: string) => d.split("-").reverse().join("/");
const field = "block h-11 min-w-0 w-full rounded-md border bg-background px-2 text-base";
type Props = {
  today: string; rows: Debit[]; past: number;
  selected: number; known: number; flagged: number;
};

export function LoanCoverPanel({ today, rows, past, selected, known, flagged }: Props) {
  const end = plusDays(today,90);
  const initial = { cash:"", floor:"", receipt:"", when:today, delay:"7", hold:false, gaps:false };
  const [form,set] = useState(initial);
  const cash = readEuros(form.cash), floor = readEuros(form.floor), receipt = readEuros(form.receipt);
  const validDay = form.when.length === 10 && form.when >= today && form.when <= end;
  const delay = Number(form.delay);
  const validDelay = /^\d{1,2}$/.test(form.delay) && delay <= 90;
  const sim = cash !== null && floor !== null && receipt !== null && (!receipt || (validDay && validDelay))
    ? coverage(rows,today,{cash,floor,receipt,when:receipt ? form.when : today,delay:receipt ? delay : 0,hold:form.hold ? past : 0})
    : null;
  const provisional = !!flagged || known < selected;
  const weeks = sim?.weeks.filter(w=>!form.gaps || w.low < 0);
  return (
      <section aria-label="Couverture des emprunts" className="space-y-3 pb-3">
        <p>Du {date(today)} au {date(end)} · {selected} prêt(s) sélectionné(s). Les filtres des prêts s’appliquent, indépendamment de la période du calendrier.</p>
        {!known ? <p>{selected ? "Calcul indisponible sans échéancier exploitable." : "Sélectionnez un prêt."}</p> : <>
          <p>Simulation temporaire sans enregistrement. Saisissez les fonds affectés aux prêts. Les champs monétaires vides valent zéro. Les autres flux de la société sont exclus.</p>
          {provisional && <p className="font-medium text-warning">Estimation partielle · {flagged} tableau(x) à vérifier. Les sommes manquantes ne sont pas estimées.</p>}
          <div className="grid min-w-0 gap-3 sm:grid-cols-2">
            {([["cash","Fonds disponibles (€)"],["floor","Réserve à conserver (€)"],["receipt","Apport prévu (€)"]] as const).map(([k,label])=>
              <label key={k} className="min-w-0">{label}
                <input inputMode="decimal" className={field} placeholder="0,00" value={form[k]} aria-invalid={readEuros(form[k])===null}
                  onChange={e=>set({...form,[k]:e.target.value})}/>
              </label>)}
            {!!receipt && <>
              <label className="min-w-0">Jour de disponibilité
                <input type="date" className={field} min={today} max={end} value={form.when} aria-invalid={!validDay}
                  onChange={e=>set({...form,when:e.target.value})}/>
              </label>
              <label className="min-w-0">Retard simulé en jours
                <input className={field} inputMode="numeric" value={form.delay} aria-invalid={!validDelay}
                  onChange={e=>set({...form,delay:e.target.value})}/>
              </label>
            </>}
          </div>
          {past>0 && <label className="flex min-h-11 items-center gap-2">
            <input type="checkbox" checked={form.hold} onChange={e=>set({...form,hold:e.target.checked})}/>
            Provisionner dès maintenant les dates passées à vérifier ({money(past)})
          </label>}
          <button type="button" className="min-h-11 rounded-md border px-3 text-primary" onClick={()=>set(initial)}>Effacer cet essai</button>
          {!sim ? <p role="alert">Vérifiez les montants positifs ou nuls (10 chiffres et 2 décimales au maximum), la date dans la période et le retard de 0 à 90 jours.</p> : <>
            <div className="space-y-2 rounded-md bg-muted/50 p-3" role="status">
              <p>Débits connus · <strong>{money(sim.cumulative)}</strong> · Marge initiale après réserve et provision · {money(sim.opening)}</p>
              <p className="font-semibold">{sim.normal.gap
                ? "À ajouter dès le départ pour respecter la réserve · "+money(sim.normal.gap)
                : provisional ? "Pas de manque sur les seules lignes connues. Couverture à confirmer." : "Réserve respectée sur les échéances connues."}</p>
              {sim.normal.first && <p>Premier manque le {date(sim.normal.first)} · maximum le {date(sim.normal.worst)} · {sim.normal.negative} clôture(s) sous la réserve</p>}
              <p>Marge finale · {money(sim.normal.end)}</p>
              {!!receipt && <>
                <p>Apport compté avant les débits du jour, après contrôle de la réserve initiale. Sans apport, besoin initial de {money(sim.base.gap)}.</p>
                <p>Si reçu le {date(sim.delayed)}{sim.delayed>end ? " (hors période)" : ""} · besoin initial de {money(sim.late.gap)} · supplément de {money(sim.late.gap-sim.normal.gap)}
                {sim.late.first && " · premier manque le "+date(sim.late.first)}</p>
              </>}
            </div>
            {sim.cumulative>0 && <div>
              <p>Jour le plus chargé · {date(sim.heavy.day)} · {money(sim.heavy.amount)}</p>
              <p>Semaine la plus chargée · du {date(sim.peak.start)} au {date(sim.peak.end)} · {money(sim.peak.amount)}</p>
              {sim.grouped.length>0 && <details>
                <summary className="min-h-11 cursor-pointer py-3">Plusieurs prêts le même jour ({sim.grouped.length})</summary>
                {sim.grouped.map(d=><p key={d.day}>{date(d.day)} · {money(d.amount)} · {d.loans.map(l=>l.label+" ("+l.lender+")").join(", ")}</p>)}
              </details>}
            </div>}
            <label className="flex min-h-11 items-center gap-2">
              <input type="checkbox" checked={form.gaps} onChange={e=>set({...form,gaps:e.target.checked})}/>
              Uniquement les semaines avec une clôture sous la réserve
            </label>
            <p>Marges avant tout complément, avec l’apport à la date prévue. Ouvrez une semaine pour voir les débits.</p>
            {!weeks?.length && <p>Aucune clôture sous la réserve sur les lignes connues.</p>}
            {weeks?.map(w=><details key={w.start} className="border-t">
              <summary className="min-h-11 cursor-pointer py-3">
                {date(w.start)} – {date(w.end)} · Débits {money(w.amount)}<br/>
                Minimum {money(w.low)} · Fin de semaine {money(w.close)}
              </summary>
              {!w.entries.length && <p>Aucun débit connu cette semaine.</p>}
              {w.entries.map(d=><div key={d.day} className="mb-3">
                <p className="font-medium">{date(d.day)} · {money(d.amount)} · Marge {money(d.normal)}</p>
                {d.loans.map(l=><p key={l.id}>{l.label} · {l.lender} · {money(l.cents)}{l.partial && " (reste partiel)"}</p>)}
              </div>)}
            </details>)}
          </>}
        </>}
      </section>
  );
}
