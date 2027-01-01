"use client";
import {useState} from "react";
import { Shares } from "./temporary";

export function Fingerprint({name,value,onChange,onBusy}:{name:string;value?:string;onChange:(hash:string|undefined)=>void;onBusy?:(busy:boolean)=>void}){
  const [error,setError]=useState("");
  const [busy,wait]=useState(false);
  return <div className="break-all">
    <label>{name} · version du PDF <input type="file" accept="application/pdf" disabled={busy} onChange={async e=>{
      const file=e.target.files?.[0];if(!file)return;
      e.target.value="";setError("");wait(true);onBusy?.(true);
      try{
        if(file.size>10*1024*1024 || !(await file.slice(0,5).text()).startsWith("%PDF-"))throw Error();
        const digest=await crypto.subtle.digest("SHA-256",await file.arrayBuffer());
        onChange(Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,"0")).join(""));
      }catch{onChange(undefined);setError("Lecture impossible · vérifiez le PDF de 10 Mo maximum.");}
      finally{wait(false);onBusy?.(false);}
    }}/></label>
    {busy?"Lecture…":value && <p>SHA-256 · {value} <button type="button" className="underline" onClick={()=>onChange(undefined)}>Détacher</button></p>}
    {error && <p role="alert">{error}</p>}
  </div>;
}
export function PeriodShares({total,lots}:{total:number;lots:number}){
  const [labels,set]=useState(["",""]);
  return <details>
    <summary>Rapprocher les périodes des titulaires avec les lots</summary>
    {labels.map((v,i)=><label className="block" key={i}>Titulaire et période {i+1} <input value={v} onChange={e=>set(labels.map((x,j)=>i===j?e.target.value:x))}/></label>)}
    <button className="underline" type="button" onClick={()=>set([...labels,""])}>Ajouter une période</button>
    {lots!==total?"Écart sur les lots":labels.every(x=>x.trim()) && new Set(labels.map(x=>x.trim().toLowerCase())).size===labels.length?
      <Shares title="Même somme que les lots, sans cumul" labels={labels} total={total}/>:<p>Renseignez des périodes distinctes. Les parts sont des hypothèses.</p>}
  </details>;
}
