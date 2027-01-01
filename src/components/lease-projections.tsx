"use client";
import {useState} from "react";
import {indexedRent,occupation} from "@/lib/management-review";

const style = "block w-full min-w-0 rounded border bg-background p-2";
const euro = (n:number)=>(n/100).toLocaleString("fr-FR",{style:"currency",currency:"EUR"});
export function RentPreview({initial,period}:{initial:number;period:string}) {
  const [values,set] = useState([String(initial),"","","","","",""]);
  const [rent,base,next,start,end,effect,free] = values;
  const r = indexedRent(rent,base,next,start,end,effect,free);
  return <details className="space-y-2 rounded border p-3">
    <summary className="cursor-pointer">Simuler le prochain loyer indexé</summary>
    <p>Hypothèse temporaire HT hors charges, sans plafond ni émission. Saisissez une période entière ({period}).
      Dates incluses, franchise totale jusqu’au dernier jour indiqué. Laissez vide en son absence.</p>
    <div className="grid gap-2 sm:grid-cols-2">
      {["Loyer de période (€)","Indice de référence","Nouvel indice","Début de période","Fin de période","Effet de la révision","Dernier jour gratuit"].map((label,i)=>
        <label key={label}>{label}<input className={style} type={i>=3?"date":"text"} value={values[i]}
          onChange={e=>set(values.map((v,j)=>j===i?e.target.value:v))}/></label>)}
    </div>
    {r ? <div role="status">
      <p>Loyer révisé · {rent} € × {next} / {base} = {euro(r.revised)}</p>
      <p>Franchise · {r.freeDays} j. Avant révision · {r.priorDays}/{r.days} = {euro(r.prior)}.
        Après révision · {r.newDays}/{r.days} = {euro(r.current)}.</p>
      <strong>Période simulée · {euro(r.prior+r.current)}</strong>
    </div> : <p>Vérifiez les montants, les indices et la date d’effet dans la période.</p>}
  </details>;
}

export function LotTimeline({lots,start,end}:{lots:{id:string;number:string}[];start:string;end:string}) {
  const [until,setUntil] = useState(end);
  const [dates,set] = useState<Record<string,string[]>>({});
  return <details className="space-y-3 text-sm">
    <summary className="cursor-pointer">Simuler les entrées et sorties par lot</summary>
    <p>Depuis le {start}. Hypothèse d’une occupation par lot, sans relocation. Dates incluses, sortie vide pour une occupation jusqu’à la fin. Aucune modification du bail.</p>
    <label>Fin de projection<input className={style} type="date" value={until} onChange={e=>setUntil(e.target.value)}/></label>
    {lots.map(({id,number})=>{
      const pair = dates[id] ?? [start,""];
      const lengths = occupation(start,until,pair[0],pair[1]);
      return <fieldset key={id} className="space-y-1">
        <legend className="font-medium">Lot {number}</legend>
        {["Entrée","Dernier jour occupé"].map((label,i)=><label key={label}>{label} · {number}
          <input type="date" className={style} value={pair[i]} onChange={e=>set({...dates,[id]:pair.map((v,j)=>i===j?e.target.value:v)})}/></label>)}
        {lengths ? <>
          <div aria-hidden className="flex h-3 overflow-hidden rounded bg-muted">
            {lengths.map((n,i)=><span key={i} style={{flex:n}} className={i===1?"bg-primary":"bg-amber-300"}/>)}
          </div>
          <p>Vacance avant · {lengths[0]} j · Occupation · {lengths[1]} j · Vacance après · {lengths[2]} j</p>
        </> : <p>Vérifiez les dates du lot dans la projection.</p>}
      </fieldset>;
    })}
  </details>;
}
