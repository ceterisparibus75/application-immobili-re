"use client";
import {useState} from "react";
type Proof={email:string;day:string;status:string;delivered:boolean};
export function ReceiptFilter({rows}:{rows:Proof[]}){
  const [email,setEmail]=useState(""),[date,setDate]=useState(""),[limit,setLimit]=useState(50);
  const filtered=rows.filter(r=>(!date || r.day===date) && r.email.toLowerCase().includes(email.trim().toLowerCase()));
  return <div className="space-y-2">
    <label>Destinataire <input type="search" value={email} onChange={e=>{setEmail(e.target.value);setLimit(50);}}/></label>
    <label>Jour de l’envoi <input type="date" value={date} onChange={e=>{setDate(e.target.value);setLimit(50);}}/></label>
    <p role="status">{filtered.length} sur {rows.length} preuves · la livraison technique ne prouve pas la lecture.</p>
    {filtered.slice(0,limit).map((r,i)=><p key={i}>{r.day} · {r.email} · {r.status} · {r.delivered?"PDF livré techniquement":"Remise du PDF à vérifier"}</p>)}
    {filtered.length>limit && <button className="underline" onClick={()=>setLimit(limit+50)}>Afficher les 50 suivantes</button>}
  </div>;
}
