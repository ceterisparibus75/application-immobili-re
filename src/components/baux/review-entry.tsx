"use client";
import { useState } from "react";
import Link from "next/link";
import { neighborLeases } from "@/actions/lease-neighbors";

export function Neighbors({societyId,lots,date,months}:{societyId?:string;lots:string[];date:string;months:string}) {
  const ids = lots.filter(Boolean);
  return societyId && ids.length && date && Number(months)>0 ?
    <Check key={JSON.stringify([societyId,ids,date,months])} input={{societyId,lots:ids,date,months:Number(months)}}/> : null;
}
function Check({input}:{input:unknown}){
  const [rows,show]=useState<Awaited<ReturnType<typeof neighborLeases>>>();
  const [busy,wait]=useState(false);
  return <div className="space-y-2 rounded border p-3 text-sm">
    <button className="underline" type="button" disabled={busy} onClick={async()=>{
      wait(true);
      try {show(await neighborLeases(input));} catch {show(null);} finally {wait(false);}
    }}>{busy?"Recherche…":"Vérifier les autres baux sur ces lots"}</button>
    <div role="status">{rows===null?"Vérification indisponible.":rows && (rows.length?
      "Chevauchements possibles, y compris les prolongations à vérifier. Aucune fusion automatique.":"Aucun autre bail repéré pour ces critères.")}</div>
    {rows?.slice(0,20).map(x=><Link className="block underline" target="_blank" rel="noopener noreferrer" key={x.id} href={`/baux/${x.id}`}>{x.leaseNumber||"Sans numéro"} · {x.startDate} · {x.status}</Link>)}
    {rows && rows.length>20 && <p>20 premiers résultats uniquement.</p>}
  </div>;
}

const fields={startDate:"Début",durationMonths:"Durée",baseRentHT:"Loyer HT",paymentFrequency:"Périodicité",depositAmount:"Dépôt",indexType:"Indice"};
type Values=Record<keyof typeof fields,string>;
export function SourceReview({file,initial,current}:{file:File;initial:Values;current:Values}){
  return <details className="space-y-2 rounded border p-3 text-sm">
    <summary>Comparer la saisie au PDF · contrôle manuel</summary>
    <p>Relevez le numéro de page sur l’original. Les valeurs extraites restent à confirmer.</p>
    {(Object.keys(fields) as (keyof Values)[]).map(k=><SourceField key={k+current[k]} label={fields[k]} initial={initial[k]} value={current[k]} file={file}/>)}
  </details>;
}
function SourceField({label,initial,value,file}:{label:string;initial:string;value:string;file:File}){
  const [page,set]=useState("");
  const [observed,read]=useState("");
  return <div className="flex flex-wrap gap-2 border-t py-2">
    <strong>{label}</strong> Extraction {initial||"absente"} · Saisie {value||"vide"} {initial!==value?"· Écart à vérifier":""}
    <label>Page <input className="w-16 border" value={page} type="number" min="1" onChange={e=>set(e.target.value)}/></label>
    <button className="underline" type="button" onClick={()=>{
      const url=URL.createObjectURL(file);
      window.open(url+"#page="+(/^[1-9]\d*$/.test(page)?page:"1"),"_blank","noopener,noreferrer");
      setTimeout(()=>URL.revokeObjectURL(url),60000);
    }}>Lire le PDF</button>
    <label>Valeur lue sur la pièce <input className="w-32 border" value={observed} onChange={e=>read(e.target.value)}/></label>
    {observed && <span role="status">{observed.trim()===value.trim()?"Concordance textuelle":"Divergence avec la pièce · vérifier la saisie"}</span>}
    <label key={page+":"+observed}><input type="checkbox"/> Vérifié pour cette saisie</label>
  </div>;
}
