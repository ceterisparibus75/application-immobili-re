"use client";
import { useState } from "react";
import Link from "next/link";
import { matchesSearch } from "@/lib/supplier-split";
import { formatCurrency as eur } from "@/lib/utils";
import { toParisDayKey } from "@/lib/paris-date";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export type Issue={id:string;section:string;title:string;detail:string;flags:string[];amount:number;date:Date;href:string;action:string;peer?:string};
export function Issues({issues}:{issues:Issue[]}) {
  const [tab,set]=useState("Tout");
  const [query,search]=useState("");
  const [limit,more]=useState(40);
  const shown=issues.filter(r=>(tab==="Tout"||r.section===tab)&&matchesSearch(query,[r.title,r.detail,...r.flags],r.amount));
  return <section className="rounded-xl border bg-card">
    <div className="flex flex-wrap items-center gap-2 p-4">
      {["Tout","Dépenses","Banque","Refacturation"].map(t=>
        <Button key={t} size="sm" aria-pressed={tab===t} variant={tab===t?"default":"outline"} onClick={()=>{set(t);more(40);}}>
          {t} · {issues.filter(i=>t==="Tout"||i.section===t).length}</Button>)}
      <Input type="search" className="sm:ml-auto sm:max-w-xs" aria-label="Filtrer les contrôles" placeholder="Montant, libellé, anomalie…" value={query} onChange={e=>{search(e.target.value);more(40);}}/>
    </div>
    {!shown.length && <p className="p-6 text-center text-muted-foreground">Aucun élément pour cette sélection.</p>}
    {shown.slice(0,limit).map(r=><article key={r.id} className="grid gap-3 border-t p-4 text-sm lg:grid-cols-[minmax(0,1fr)_auto_12rem] items-center">
      <div className="min-w-0 break-words"><p className="text-muted-foreground">{toParisDayKey(r.date).split("-").reverse().join("/")} · {r.detail}</p>
        <p className="font-medium my-1">{r.title}</p>
        <div className="flex flex-wrap gap-2">{r.flags.map(f=><span key={f} className="rounded-md bg-warning-soft text-warning px-2 py-1 text-xs">{f}</span>)}</div>
      </div>
      <strong className="tabular-nums">{eur(r.amount)}</strong>
      <div className="flex flex-wrap lg:flex-col gap-2 text-center">
        <Button asChild size="sm" variant="outline"><Link href={r.href+(r.action==="Vérifier en banque"?"#banque":"")}>{r.peer?"Ouvrir la charge":r.action}</Link></Button>
        {r.peer && <Link className="underline text-primary" target="_blank" href={"/charges/"+r.peer}>Ouvrir l’autre ligne</Link>}
        {(r.section==="Banque"||r.flags.includes("Justificatif manquant")) && <Link className="underline text-primary" target="_blank" href="/documents">Chercher dans la GED</Link>}
      </div>
    </article>)}
    {shown.length>limit && <Button className="m-4" variant="outline" onClick={()=>more(limit+40)}>Afficher la suite · {shown.length-limit}</Button>}
  </section>;
}
