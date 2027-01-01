"use client";
import { useState } from "react";

export function distribute(total:number,weights:string[]) {
  const nums=weights.map(w=>/^\d{1,3}([.,]\d{1,2})?$/.test(w)?Math.round(Number(w.replace(",","."))*100):NaN);
  if(!Number.isSafeInteger(total) || total<0 || total>Number.MAX_SAFE_INTEGER/10000 || nums.reduce((a,b)=>a+b,0)!==10000)return null;
  const amounts=nums.map(n=>Math.floor(n*total/10000));
  const remainder=total-amounts.reduce((a,b)=>a+b,0);
  nums.map((n,i)=>({i,frac:n*total%10000})).sort((a,b)=>b.frac-a.frac||a.i-b.i)
    .slice(0,remainder).forEach(({i})=>amounts[i]++);
  return amounts;
}
const euro=(n:number)=>(n/100).toLocaleString("fr-FR",{style:"currency",currency:"EUR"});
export function Shares({labels,total,title}:{labels:string[];total:number;title:string}){
  const [values,set]=useState<string[]>([]);
  const amounts=distribute(total,labels.map((_,i)=>labels.length===1?"100":values[i]??""));
  return <div className="space-y-2 border-l-2 pl-3">
    <strong>{title} · {euro(total)}</strong>
    {labels.map((label,i)=><label className="block" key={i}>{label} % <input className="w-20 rounded border p-1" inputMode="decimal" readOnly={labels.length===1}
      value={labels.length===1?"100":values[i]??""} onChange={e=>{const next=[...values];next[i]=e.target.value;set(next);}}/> {amounts && euro(amounts[i])}</label>)}
    <p role="status">{amounts?"Somme vérifiée. Centimes attribués aux plus forts restes.":"Indiquez les parts documentées pour atteindre 100 %."}</p>
  </div>;
}

export function ControlExport({rows,day}:{rows:string[];day:string}){
  const [visible,show]=useState(false);
  return <section className="space-y-2 rounded border p-4">
    <button className="underline" onClick={()=>show(!visible)}>Prévisualiser le dossier de contrôle</button>
    {visible && <><p>Synthèse du {day} · sans pièces jointes ni transmission.</p>
      <ul>{rows.map((r,i)=><li key={i}>{r}</li>)}</ul>
      <button className="underline" onClick={()=>{
        const url=URL.createObjectURL(new Blob([["Contrôle du "+day,...rows].join("\n")],{type:"text/plain;charset=utf-8"}));
        const a=document.createElement("a");a.href=url;a.download="controle-bail-"+day+".txt";a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
      }}>Télécharger cette synthèse</button></>}
  </section>;
}
export function Scenarios({total}:{total:number}){
  const [delta,set]=useState("0");
  const valid=/^-?\d{1,3}([.,]\d{1,2})?$/.test(delta) && Number(delta.replace(",","."))>=-100;
  return <label>Hypothèse temporaire sur le loyer HT (%) <input className="w-20 border p-1" value={delta} onChange={e=>set(e.target.value)}/>
    <span role="status">{valid?" → "+euro(Math.round(total*(100+Number(delta.replace(",","."))))):" Valeur à vérifier"}</span></label>;
}

export function DepositScenario({balance}:{balance:number}){
  const [proposal,set]=useState(""),[dispute,contest]=useState(""),[proof,setProof]=useState(false);
  const parse=(v:string)=>/^\d{1,9}([,.]\d{1,2})?$/.test(v)?Math.round(Number(v.replace(",","."))*100):NaN;
  const amount=parse(proposal),held=parse(dispute||"0");
  return <details className="space-y-2"><summary>Tester une retenue supplémentaire · sans enregistrement</summary>
    <label className="block">Proposée (€) <input value={proposal} onChange={e=>{set(e.target.value);setProof(false);}}/></label>
    <label className="block">Dont contestée (€) <input value={dispute} onChange={e=>contest(e.target.value)}/></label>
    <label><input type="checkbox" checked={proof} onChange={e=>setProof(e.target.checked)}/> Justificatif vérifié manuellement</label>
    <p role="status">{!(held<=amount)?"Indiquez les montants et vérifiez la part contestée.":!proof?"Pièce non vérifiée · aucun montant déduit.":
      "Solde théorique après la seule part non contestée · "+euro(Math.round(balance*100)-amount+held)+" · en attente "+euro(held)+" (solde négatif à recevoir)"}</p>
  </details>;
}
export function Equipment({before,after}:{before?:string|null;after?:string|null}){
  const lines=(value?:string|null)=>(value||"").split("\n").map(v=>v.trim()).filter(Boolean);
  const a=lines(before),b=lines(after);
  if(!a.length && !b.length)return <p>Équipements non documentés dans les notes.</p>;
  return <details><summary>Mentions d’équipements à rapprocher dans les notes</summary>
    {Array.from(new Set([...a,...b])).map(line=><p key={line}>{line} · {a.includes(line)?b.includes(line)?"deux constats":"entrée seulement":"sortie seulement"}</p>)}
    <p>Une mention absente ne prouve pas une dégradation.</p>
  </details>;
}
export function RoleReview(){
  const [count,add]=useState(1);
  return <details>
    <summary>Rapprocher les rôles avec les pièces datées</summary>
    <p>Annotations temporaires, effacées en quittant cette page. Une ligne par rôle et par période.</p>
    {Array.from({length:count},(_,i)=><fieldset className="flex flex-wrap gap-2 py-2" key={i}>
      <legend>Vérification {i+1}</legend>
      <label>Nom <input autoComplete="off"/></label>
      <label>Rôle <select>{["À identifier","Signataire","Cotitulaire","Occupant","Destinataire des factures"].map(v=><option key={v}>{v}</option>)}</select></label>
      <label>Du <input type="date"/></label><label>Au <input type="date"/></label>
      <label>Source <input autoComplete="off"/></label>
    </fieldset>)}
    <button className="underline" onClick={()=>add(count+1)}>Ajouter un rôle</button>
  </details>;
}
