"use client";
import React, {useState} from "react";
import type {Note} from "@/lib/supplier-workbench";

import {inboxReview,inboxChoices,type InboundRow} from "@/lib/supplier-workbench/inbound-review";
import {purchaseReview,purchaseChoices,matches,type PurchaseRow} from "@/lib/supplier-workbench/purchases";
type ReviewNote=Note & {tags?:string[];href?:string;action?:string;priority?:number};
const labels=["Destinataire","Rattrapage","Réception","Justificatifs","Échanges","Incidents"];
type Props={
  groups:Note[]; examples:Note[][]; shared:boolean;
  purchases:PurchaseRow[]; today?:string; purchasePage?:number; purchaseTotal?:number;
  inbox:InboundRow[];inboxPage?:number;inboxMore?:boolean;
};
const guides=[
 "Comparer le nom et le SIREN lus dans le bloc acheteur du PDF avec le XML. Vérifier les annexes séparément. Si le numéro est déduit ou contradictoire, suspendre l’affectation.",
 "Les groupes rapprochent des indices sur la page affichée. Revoir aussi les archives, rejets, appels et ordres en attente avant toute reprise. Un groupe ne signifie pas une seule dette.",
 "Les pièces non importées sont séparées des achats. Plusieurs traces peuvent correspondre au même original.",
 "Comparer l’original, la période, les avoirs et les débits partiels ou groupés. Ne jamais affecter deux fois le même mouvement.",
 "Vérifier la référence, la version, les réponses humaines et les pièces reçues. Une déclaration de paiement seule ne suffit pas.",
 "Distinguer le démarrage, la fin de lecture et la fermeture du processus. Une file vide ne prouve pas une relève réussie."
];
export function SupplierDesk({groups,examples,purchases,inbox,shared,inboxPage=1,inboxMore=false,today="",purchasePage=1,purchaseTotal}:Props){
  const [view,setView]=useState(0);
  const [query,search]=useState("");
  const [demo,simulate]=useState(false);
  const [limit,show]=useState(10);
  const [filter,choose]=useState("");
  const [rank,sort]=useState(false);
  const reset=()=>{choose("");sort(false);show(10);search("");simulate(false)};
  const reception=view===2||view===5;
  const choices=demo?[]:view===3?purchaseChoices:reception?inboxChoices:[];
  const rows:ReviewNote[]=demo?examples[view-2]:view===1?groups:view===3?purchases.map(p=>purchaseReview(p,today)):reception?
    inboxReview(inbox).filter(r=>view===2||r.incident):
    purchases.map(r=>({title:r.issuer+" · "+r.ref,detail:view===0?"Vérifier le destinataire sur l’original":
      "Réponse et justificatifs à vérifier auprès du fournisseur"}));
  const filtered=rows.filter(r=>(!filter||r.tags?.includes(filter))&&matches(r.title+" "+r.detail,query));
  if(rank)filtered.sort((a,b)=>(a.priority??9)-(b.priority??9));
  return <section aria-label="Contrôles fournisseurs" className="min-w-0 space-y-3 rounded-xl border p-4 text-sm">
    <h2 className="font-semibold">Contrôles fournisseurs</h2>
    <div className="flex flex-wrap gap-2">{labels.map((label,i)=><button type="button" key={label} aria-pressed={i===view}
      className="rounded-lg border px-3 py-2 aria-pressed:bg-primary aria-pressed:text-primary-foreground" onClick={()=>{reset();setView(i)}}>{label}</button>)}</div>
    <p>{guides[view]}</p>
    {view>=2&&<button type="button" className="underline" onClick={()=>{reset();simulate(!demo)}}>{demo?"Revenir à la page":"Tester sur des exemples fictifs"}</button>}
    <p className="font-medium">{demo?"Simulation · exemples fictifs uniquement":"Page affichée uniquement · contrôle humain, sans enregistrement"}</p>
    {!demo&&shared&&<a href="#reception-commune" className="underline">Consulter la réception commune si autorisée</a>}
    {!demo&&[0,1,3,4].includes(view)&&<p>Achats · page {purchasePage} · {purchases.length} sur {purchaseTotal??purchases.length} après filtres de la liste. Vérifier les autres pages avant de conclure.</p>}
    {!demo&&reception&&<p>Réception · page {inboxPage} · {inbox.length} {inbox.length===1?"pièce":"pièces"} sur cette page{inboxMore?" · suite disponible":""}. Les délais sont calculés à l’ouverture. Actualiser avant toute décision.</p>}
    {choices.length>0&&<div className="flex flex-wrap items-end gap-3">
      <label className="min-w-0">Contrôle à effectuer
        <select className="mt-1 block max-w-full rounded-lg border p-2" value={filter} onChange={e=>{choose(e.target.value);show(10)}}>
          <option value="">Tous les contrôles</option>
          {choices.map(c=><option key={c} value={c}>{c} ({rows.filter(r=>r.tags?.includes(c)).length})</option>)}
        </select>
      </label>
      <button type="button" className="rounded-lg border px-3 py-2" aria-pressed={rank} onClick={()=>{sort(!rank);show(10)}}>{rank?"Revenir à l’ordre initial":"Priorités en premier"}</button>
    </div>}
    <label className="block">Rechercher une référence ou un motif
      <input type="search" value={query} onChange={e=>{search(e.target.value);show(10)}} className="mt-1 block w-full max-w-md rounded-lg border p-2"/></label>
    {(filter||query||rank)&&<button type="button" className="underline" onClick={()=>{choose("");search("");sort(false);show(10)}}>Effacer les filtres locaux</button>}
    <p role="status">{filtered.length} {view===1?"groupe":"résultat"}{filtered.length>1?"s":""} · {labels[view]}</p>
    <ul className="divide-y">{filtered.slice(0,limit).map((r,i)=><li className="py-2 [overflow-wrap:anywhere]" key={i}>
      <strong>{r.title}</strong><p>{r.detail}</p>
      {!demo&&r.href&&<a href={r.href} className="inline-block py-1 underline" aria-label={r.action+" · "+r.title}>{r.action}</a>}</li>)}</ul>
    {limit<filtered.length&&<button type="button" onClick={()=>show(limit+10)}>Voir la suite</button>}
  </section>;
}
