"use client";

import {useEffect,useRef,useState} from "react";
import Link from "next/link";
import {useSearchParams} from "next/navigation";
import {useSociety} from "@/providers/society-provider";
import {readActiveSocietyCookie} from "@/lib/active-society-cookie";
import {readDesk,verifyDesk,attachDesk} from "@/actions/lease-desk";
import {verifyParts,compareUnits,euro,money,net,portion,cents,linkDecision,changes,checkDraft,slots,taxRisk} from "@/lib/lease-desk";

type Desk=NonNullable<Awaited<ReturnType<typeof readDesk>>>;
type Doc=Desk["docs"][number];
const field="border rounded-md p-2 w-full bg-background";
const button="rounded-md border px-3 py-2 font-medium hover:bg-muted disabled:opacity-50";
const box="rounded-xl border bg-background p-4 space-y-3";
const blank=(n:number|null)=>n==null?"":String(n);
function initial(d:Doc){
  return {site:d.buildingId,slot:d.slot,nominal:blank(d.nominal),report:blank(d.carry),credit:blank(d.credit),due:blank(d.due),received:d.received,
    nature:"À qualifier",lease:d.leaseId||"",lot:d.lotId||"",selected:false,include:slots.includes(d.slot)&&!d.historical};
}
type Edit=ReturnType<typeof initial>;
function calculation(e:Edit){
  const [a,b,c,d]=[e.nominal,e.report,e.credit,e.due].map(money);
  return a!=null&&b!=null&&c!=null&&d!=null?net(a,b,c,d):null;
}
const labels:Record<string,string>={nominal:"nominal",due:"net",credit:"crédit",report:"report",lease:"bail",lot:"lot",site:"immeuble",slot:"période",nature:"nature",received:"réception",include:"sélection"};
function remember(key:string,data:unknown){try{sessionStorage.setItem(key,JSON.stringify(data));}catch{}}
function recall<T>(key:string,fallback:T):T{try{return JSON.parse(sessionStorage.getItem(key)||"null")??fallback;}catch{return fallback;}}
export default function Page(){
  const {activeSociety}=useSociety();
  const params=useSearchParams();
  if(!activeSociety)return <p>Choisissez une société.</p>;
  const piece=params.get("societe")===activeSociety.id?params.get("piece")||"":"";
  return <Review key={activeSociety.id+":"+piece} s={activeSociety.id} piece={piece}/>;
}
function Review({s,piece}:{s:string,piece:string}){
  const [year,setYear]=useState(new Date().getFullYear());
  const [data,setData]=useState<Desk|null>(null);
  const [message,tell]=useState("Chargement de la revue…");
  const [site,choose]=useState("");
  const [offset,setOffset]=useState(0);
  const [progress,setProgress]=useState("");
  const [edits,edit]=useState<Record<string,Partial<Edit>&{baseline?:string}>>({});
  const [unverified,flag]=useState<Set<string>>(new Set());
  const [hashes,identify]=useState<Record<string,string>>({});
  const [previous,save]=useState<Record<string,string>>({});
  const [only,filter]=useState(false);
  const [summary,show]=useState("");
  const [busy,setBusy]=useState(false);
  const lock=useRef(false);
  const seq=useRef(0);
  const key="revue-baux:"+s;
  const active=()=>readActiveSocietyCookie(document.cookie)===s;
  const requested=useRef({year,reset:false});
  const owner=useRef("");
  const interrupted=useRef(false);
  const reconnect=useRef<ReturnType<typeof setTimeout>|null>(null);
  const [reading,setReading]=useState(false);
  const [offline,setOffline]=useState(false);
  function hide(){
    seq.current++;
    setData(null);show("");identify({});flag(new Set());setReading(false);
  }
  function disconnect(){
    if(reconnect.current!==null){clearTimeout(reconnect.current);reconnect.current=null;}
    hide();interrupted.current=true;setOffline(true);
    tell("Hors connexion. Le dossier sera relu au retour du réseau. Aucun lien ne sera renvoyé automatiquement.");
  }
  function denied(){
    hide();edit({});owner.current="";interrupted.current=false;
    setOffline(false);tell("Accès indisponible ou société modifiée. Revenez aux baux.");
  }
  async function load(y:number,reset=false,notice=""){
    requested.current={year:y,reset};
    if(reconnect.current!==null){clearTimeout(reconnect.current);reconnect.current=null;}
    if(!navigator.onLine){disconnect();return;}
    hide();setOffline(false);setReading(true);
    const current=seq.current;
    tell("Vérification des accès et des sources…");
    const result=await readDesk({societyId:s,year:y}).catch(()=>undefined);
    if(current!==seq.current)return;
    if(!navigator.onLine){disconnect();return;}
    setReading(false);
    if(!active()||result===null){denied();return;}
    if(!result){
      interrupted.current=true;
      tell("Lecture interrompue. Réessayez pour vérifier l’état des liens avant toute nouvelle confirmation.");
      return;
    }
    const focus=result.docs.find(x=>x.id===piece);
    const saved=recall(key+result.owner,{year:y,site:""});
    const preferred=piece&&focus&&!owner.current?focus.buildingId:saved.site;
    choose(result.sites.some(b=>b.id===preferred)?preferred:"");
    if(reset||owner.current!==result.owner){edit({});setOffset(0);filter(false);}
    else edit(old=>Object.fromEntries(Object.entries(old).map(([k,v])=>[k,{...v,selected:false}])));
    owner.current=result.owner;
    requested.current={year:y,reset:false};
    save(recall(key+result.owner+y,{}));setYear(y);setData(result);
    tell(piece&&!focus?"Pièce indisponible pour cette société.":interrupted.current?
      "Dossier relu après interruption. Vérifiez les liens déjà confirmés et sélectionnez uniquement les liens manquants.":notice);
    interrupted.current=false;
  }
  function retry(){
    const next=requested.current;
    void load(next.year,next.reset);
  }
  useEffect(()=>{
    const initial=seq.current;
    queueMicrotask(()=>{
      if(seq.current===initial)void load(recall(key,new Date().getFullYear()));
    });
    const check=()=>{
      if(active())return;
      hide();edit({});owner.current="";interrupted.current=false;
      tell("Société modifiée. Revenez aux baux.");
    };
    const resume=()=>{
      if(reconnect.current!==null){clearTimeout(reconnect.current);reconnect.current=null;}
      reconnect.current=setTimeout(()=>{
        reconnect.current=null;
        if(!active()){check();return;}
        if(!lock.current&&interrupted.current)retry();
      },350);
    };
    const visible=()=>{
      if(document.visibilityState==="visible"&&!lock.current){
        if(!active())check();else retry();
      }
    };
    const cookies=(window as Window & {cookieStore?:EventTarget}).cookieStore;
    cookies?.addEventListener("change",check);
    const timer=setInterval(check,500);
    window.addEventListener("focus",check);
    window.addEventListener("offline",disconnect);
    window.addEventListener("online",resume);
    document.addEventListener("visibilitychange",visible);
    const sequence=seq,scheduled=reconnect;
    return ()=>{
      sequence.current++;
      if(scheduled.current!==null)clearTimeout(scheduled.current);
      cookies?.removeEventListener("change",check);
      clearInterval(timer);
      window.removeEventListener("focus",check);
      window.removeEventListener("offline",disconnect);
      window.removeEventListener("online",resume);
      document.removeEventListener("visibilitychange",visible);
    };
    // La clé du composant inclut la société et la pièce.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[s,piece]);
  useEffect(()=>{
    if(data){remember(key,year);remember(key+data.owner,{site,year});}
  },[data,key,year,site]);
  if(!data)return <div role="status">{message} <Link href="/baux" className="underline">Retour aux baux</Link> <button className={button} disabled={busy||reading||offline} onClick={retry}>Réessayer</button></div>;
  const desk=data;
  const docs=desk.docs;
  const values=(d:Doc)=>({...initial(d),...edits[d.id]});
  const evidence=new Set(desk.charges.flatMap(c=>c.proofs));
  const rows=docs.filter(d=>(!site||values(d).site===site||d.id===piece)&&(d.exercise===year||!d.exercise||d.id===piece||evidence.has(d.id)))
    .sort((a,b)=>Number(b.id===piece)-Number(a.id===piece));
  const selectedSite=desk.sites.find(b=>b.id===site);
  const charges=desk.charges.filter(c=>c.buildingId===site);
  const annual=desk.entries.filter(st=>st.buildingId===site&&st.type==="DECOMPTE_CHARGES");
  const current=Object.fromEntries([...docs.map(d=>[d.id,d.stamp]),...desk.charges.map(c=>["charge-"+c.id,c.stamp]),...desk.entries.map(x=>["appel-"+x.id,x.stamp]),...desk.balances.map(b=>["bail-"+b.id,b.stamp])]);
  const diff=changes(previous,current);
  const changed=new Set(diff.map(x=>x.id));
  const filtered=rows.filter(d=>!only||changed.has(d.id)||changed.has("appel-"+d.statementId));
  const size=50;
  const last=Math.max(0,Math.ceil(filtered.length/size)-1);
  const page=Math.min(last,offset);
  const visible=filtered.slice(page*size,(page+1)*size);
  const byHash=new Map<string,Doc[]>();
  for(const d of docs){
    const hash=unverified.has(d.id)?"":hashes[d.id]||d.digest;
    if(hash){
      if(!byHash.has(hash))byHash.set(hash,[]);
      byHash.get(hash)!.push(d);
    }
  }
  const candidates=rows.filter(d=>values(d).include&&values(d).site===site&&!!site);
  function stale(d:Doc){return !!edits[d.id]?.baseline&&edits[d.id].baseline!==d.sourceStamp;}
  function patch(d:Doc,fields:Partial<Edit>){
    edit(old=>({...old,[d.id]:{...old[d.id],baseline:old[d.id]?.baseline||d.sourceStamp,...fields}}));show("");tell("");
  }
  function decision(d:Doc){
    const e=values(d),l=desk.targets.find(t=>t.id===e.lease);
    return !l?"Choisir un bail":d.leaseId===e.lease&&d.lotId===e.lot&&!!e.lot?"Déjà lié":stale(d)?"Source à comparer":d.restricted?"Pièce réservée":d.historical||d.parent?"Version à examiner":linkDecision(d,l,e.lot);
  }
  async function task(work:()=>Promise<void>){
    if(lock.current||!active())return;
    if(!navigator.onLine){disconnect();return;}
    const generation=seq.current;
    lock.current=true;setBusy(true);show("");
    try{await work();}
    catch{
      if(generation===seq.current)await load(year,false,"Réponse non reçue. Vérifiez les liens avant de reprendre.");
    }finally{
      lock.current=false;setBusy(false);setProgress("");
      if(interrupted.current&&navigator.onLine&&active()&&reconnect.current===null&&generation!==seq.current)retry();
    }
  }
  const picked=rows.filter(d=>values(d).selected&&decision(d)==="Confirmer");
  async function attach(){
    const generation=seq.current;
    const items=picked.map(d=>{const e=values(d);return {doc:d.id,source:d.stamp,lease:e.lease,lot:e.lot,target:desk.targets.find(t=>t.id===e.lease)!.stamp};});
    const ok=await attachDesk({societyId:s,year,revision:desk.revision,rows:items});
    if(generation!==seq.current)return;
    await load(year,false,ok?"Liens confirmés. Les lignes déjà liées sont exclues de la reprise.":"Modification concurrente ou accès refusé. Vérifiez les propositions avant de reprendre.");
  }
  async function verify(final:boolean){
    const generation=seq.current;
    const needed=final?Array.from(new Set([...candidates.map(d=>d.id),...charges.flatMap(c=>c.proofs)])):rows.map(d=>d.id);
    if(final&&!needed.length){tell("Pièces manquantes · "+slots.join(", "));return;}
    if(!needed.length){tell("Aucune pièce à vérifier.");return;}
    let done=0;
    const result=await verifyParts(needed,async ids=>{
      if(!active()||generation!==seq.current)return null;
      setProgress("Contrôle des PDF · "+done+" / "+needed.length);
      const part=await verifyDesk({societyId:s,year,revision:desk.revision,ids});
      done+=ids.length;
      return part;
    });
    if(generation!==seq.current)return;
    if(!result||!active()){await load(year,false,"Source ou accès modifié. Reprenez la comparaison.");return;}
    identify(result);
    const failed=needed.filter(id=>!result[id]);
    flag(new Set(failed));
    if(!final){tell(Object.keys(result).length+" PDF vérifiés sur "+needed.length+"."+(failed.length?" Vérification incomplète. À revoir · "+failed.slice(0,3).map(id=>docs.find(d=>d.id===id)?.name).join(", ")+(failed.length>3?"…":""):""));return;}
    if(candidates.some(stale)){tell("Source modifiée. Comparez vos corrections avec la nouvelle version.");return;}
    const issue=checkDraft(candidates.map(d=>{
      const e=values(d);
      return {slot:e.slot,valid:!!calculation(e)?.ok&&!!e.received&&e.nature!=="À qualifier"&&slots.includes(e.slot)&&(!d.exercise||d.exercise===year),proof:!!result[d.id]};
    }));
    const duplicate=new Set(candidates.map(d=>result[d.id])).size!==candidates.length;
    if(issue||duplicate||candidates.some(d=>d.historical||values(d).site!==site||!!d.buildingId&&d.buildingId!==site)||charges.some(c=>!c.proofs.length||c.proofs.some(id=>!result[id]))){
      tell(issue||(duplicate?"Copies identiques à départager":"Vérifiez les versions, les immeubles et les preuves des dépenses"));return;
    }
    const lines=candidates.map(d=>{const e=values(d);return e.slot+" · "+d.name+" v"+d.version+" · "+e.nature+" · reçu le "+e.received+" · "+e.nominal+" + "+e.report+" − "+e.credit+" = "+e.due+" € · "+result[d.id];});
    const shares=charges.map(c=>portion(c.periodStart.toLocaleDateString("sv-SE",{timeZone:"Europe/Paris"}),c.periodEnd.toLocaleDateString("sv-SE",{timeZone:"Europe/Paris"}),year,cents(c.amount)));
    if(shares.some(p=>!p)){tell("Période de dépense invalide.");return;}
    show(["Brouillon de contrôle · "+selectedSite?.name+" · "+year,...lines,...charges.map((c,i)=>c.description+" · "+euro(cents(c.amount))+" × "+shares[i]!.covered+"/"+shares[i]!.days+" = "+euro(shares[i]!.share)+" · ajustement "+euro(shares[i]!.rounding)+" · "+c.proofs.join(", ")),
      "Dépenses de l’exercice au prorata indicatif · "+euro(shares.reduce((a,b)=>a+b!.share,0)),"Les appels et le décompte ne sont pas additionnés aux dépenses. Aucune écriture."].join("\n"));
    tell("Brouillon contrôlé localement.");
  }
  return <main className="mx-auto max-w-5xl space-y-5 text-sm break-words [overflow-wrap:anywhere]">
    <Link href="/baux" className="underline">Retour aux baux</Link>
    <h1 className="text-2xl font-bold">Revue des pièces et charges</h1>
    <p>Conservez les originaux dans Documents. Seule la confirmation des liens modifie la GED. Les corrections de brouillon restent dans cette page.</p>
    <fieldset disabled={busy} className="min-w-0 space-y-5">
      <section className={box}>
        <div className="grid gap-3 sm:grid-cols-2">
          <label>Immeuble<select className={field} value={site} onChange={e=>{setOffset(0);choose(e.target.value);show("");tell("");}}>
            <option value="">Tous les immeubles</option>{desk.sites.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
          <label>Exercice<select className={field} value={year} onChange={e=>load(+e.target.value,true)}>{Array.from({length:100},(_,i)=><option key={i}>{2099-i}</option>)}</select></label>
        </div>
        <p>{rows.filter(d=>d.direct).length} en lien direct avec un immeuble et {rows.filter(d=>!d.direct&&d.buildingId).length} par lot, bail ou relevé. {rows.filter(d=>!d.buildingId).length} sans immeuble. Chaque pièce est comptée une fois.</p>
        <div className="flex flex-wrap gap-2">
          <button className={button} onClick={()=>load(year)}>Rapprocher avant reprise</button>
          <button className={button} onClick={()=>task(()=>verify(false))}>Comparer les empreintes</button>
          <button className={button} onClick={()=>{save(current);remember(key+desk.owner+year,current);filter(false);}}>Repérer cette revue</button>
        </div>
        <label><input type="checkbox" checked={only} onChange={e=>{setOffset(0);filter(e.target.checked);}}/> Changements uniquement · {diff.length} · retraits ou accès perdus {diff.filter(d=>d.status==="Retrait").length}</label>
        <p role="status">{busy?(progress||"Contrôle en cours…"):message}</p>
      </section>
      {selectedSite&&<section className={box}>
        <h2 className="text-lg font-semibold">Présence des justificatifs</h2>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">{slots.map(slot=><div key={slot} className="bg-muted p-3 rounded-lg">{slot} · {candidates.filter(d=>values(d).slot===slot).length||"Absent"}</div>)}</div>
        <button className={button} onClick={()=>task(()=>verify(true))}>Contrôler le brouillon annuel</button>
        {summary&&<pre className="whitespace-pre-wrap break-all">{summary}</pre>}
      </section>}
      <h2 className="text-lg font-semibold">Pièces à examiner</h2>
      {last>0&&<nav aria-label="Pages des pièces" className="flex flex-wrap items-center gap-2">
        <p>Page {page+1} sur {last+1} · {filtered.length} pièces</p>
        <button className={button} disabled={!page} onClick={()=>setOffset(0)}>Première page</button>
        <button className={button} disabled={!page} onClick={()=>setOffset(page-1)}>Précédente</button>
        <button className={button} disabled={page===last} onClick={()=>setOffset(page+1)}>Suivante</button>
        <button className={button} disabled={page===last} onClick={()=>setOffset(last)}>Dernière page</button>
      </nav>}
      {visible.map(d=>{
        const e=values(d),state=decision(d),calc=calculation(e);
        const lease=desk.targets.find(t=>t.id===e.lease);
        const digest=unverified.has(d.id)?"":hashes[d.id]||d.digest;
        const copies=(byHash.get(digest)??[]).filter(x=>x.id!==d.id);
        const linked=desk.charges.filter(c=>c.proofs.includes(d.id));
        const st=desk.entries.find(a=>a.id===d.statementId);
        return <article className={box} key={d.id} id={"doc-"+d.id}>
          <h3 className="font-semibold">{d.name} · v{d.version} {diff.find(x=>x.id===d.id)?.status}</h3>
          <p>{d.unavailable?"Version à vérifier":d.historical?"Version historique":d.parent?"Version courante":"Original"}{d.parent?" · famille "+d.parent:""} · {d.source} du {d.at} · dépôt GED du {d.created} · {d.exercise||"Exercice à vérifier"} {edits[d.id]&&"· corrections locales sur "+Object.keys(edits[d.id]).filter(k=>k!=="selected"&&k!=="baseline").map(k=>labels[k]).join(", ")}</p>
          {stale(d)&&<div className="rounded border p-3">Source modifiée depuis la saisie. Vos corrections sont conservées. Nouvelle proposition disponible · nominal {blank(d.nominal)||"inconnu"} € · net {blank(d.due)||"inconnu"} €.
            <button className={button} onClick={()=>edit(old=>({...old,[d.id]:{...old[d.id],baseline:d.sourceStamp}}))}>J’ai comparé les sources</button></div>}
          {unverified.has(d.id)&&<p role="alert">PDF non vérifié. Contrôlez la disponibilité et la taille de l’original, puis relancez la comparaison.</p>}
          {copies.length>0&&<p>Contenu identique · {copies.map(c=>c.name).join(", ")}. Vérifiez les copies avant sélection.</p>}
          <div className="flex flex-wrap gap-3">
            <Link className="underline" prefetch={false} href={"/documents?documentId="+encodeURIComponent(d.rootId)}>Fiche GED</Link>
            {d.href?<a href={d.href} target="_blank" rel="noreferrer" className="underline">Ouvrir le PDF</a>:"Justificatif inaccessible"}
            {st&&<Link className="underline" href={"/releves-gestion/"+st.id}>Relevé {st.reference}</Link>}
            {linked.map(c=><a className="underline" key={c.id} href={site===c.buildingId?"#charge-"+c.id:"/charges/"+c.id}>{c.description}</a>)}
          </div>
          {st&&<p>Règlement {euro(cents(st.paidAmount))} · {st.shared?"Référence groupée à vérifier":"Individuel"} · reste {euro(cents(st.netAmount??st.totalAmount)-cents(st.paidAmount))}</p>}
          <details open={piece===d.id||undefined}>
            <summary className="cursor-pointer">Rattacher au bail · {state}</summary>
            <div className="grid gap-3 sm:grid-cols-2 py-3">
              <label>Bail<select className={field} value={e.lease} onChange={ev=>{const t=desk.targets.find(x=>x.id===ev.target.value);patch(d,{lease:ev.target.value,lot:d.lotId||(t?.lots.length===1?t.lots[0].id:""),selected:false});}}>
                <option value="">Choisir</option>{desk.targets.filter(t=>!e.site||t.lots.some(l=>l.buildingId===e.site)).map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
              <label>Lot<select className={field} value={e.lot} onChange={ev=>patch(d,{lot:ev.target.value,selected:false})}><option value="">Choisir</option>{lease?.lots.map(l=><option key={l.id} value={l.id}>{l.number}</option>)}</select></label>
            </div>
            {state==="Confirmer"?<label><input type="checkbox" checked={e.selected} onChange={ev=>patch(d,{selected:ev.target.checked})}/> Retenir ce lien sans modifier le locataire</label>:<p>{state}. Aucun remplacement de lien ni ouverture de droits.</p>}
          </details>
          <details>
            <summary className="cursor-pointer">Brouillon d’appel ou de décompte · {e.slot}</summary>
            <div className="grid gap-3 sm:grid-cols-2 py-3">
              <label>Immeuble proposé<select className={field} value={e.site} onChange={ev=>patch(d,{site:ev.target.value,selected:false})}><option value="">À vérifier</option>{desk.sites.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
              <label>Période<select className={field} value={e.slot} onChange={ev=>patch(d,{slot:ev.target.value})}>{[...slots,"Autre","Trimestre à préciser"].map(v=><option key={v}>{v}</option>)}</select></label>
              <label>Nature<select className={field} value={e.nature} onChange={ev=>patch(d,{nature:ev.target.value})}>{["À qualifier","Travaux","Fonds","Charges courantes","Frais bailleur","Taxe"].map(v=><option key={v}>{v}</option>)}</select></label>
              <label>Réception à confirmer<input className={field} type="date" value={e.received} onChange={ev=>patch(d,{received:ev.target.value})}/></label>
              {(["nominal","report","credit","due"] as const).map((k,i)=><label key={k}>{["Nominal","Reports signés","Crédit positif","Net dû"][i]} (€)<input className={field} inputMode="decimal" value={e[k]} onChange={ev=>patch(d,{[k]:ev.target.value})}/></label>)}
            </div>
            <p>Réception et période selon le relevé disponible. Montants proposés d’après {st?"le relevé du "+d.at:"les métadonnées GED"}. Reports et crédits selon la lecture GED du {d.extracted||d.created}. Vérifiez la date de réception sur la pièce.</p>
            {st&&<p>Du {d.start} au {d.end}. {st.lines.map(l=>l.label+" "+euro(cents(l.amount))).join(" · ")}</p>}
            <p>{calc?(calc.ok?"Égalité vérifiée":"Écart à examiner · "+euro(calc.delta)):"Complétez les quatre montants, y compris les zéros."}</p>
            {taxRisk(e.nature,annual.flatMap(x=>x.lines.map(l=>l.label)))&&<p>Taxe déjà mentionnée au décompte. Vérifiez avant ajout.</p>}
            <label><input type="checkbox" disabled={d.historical} checked={e.include} onChange={ev=>patch(d,{include:ev.target.checked})}/> Inclure dans le brouillon de cet exercice</label>
          </details>
        </article>;
      })}
      <button className={button} disabled={!picked.length||picked.length>100} onClick={()=>task(attach)}>Confirmer les liens ({picked.length})</button>
      {selectedSite&&<>
        <h2 className="text-lg font-semibold">Dépenses et clés de répartition</h2>
        {charges.filter(c=>!only||changed.has("charge-"+c.id)).map(c=>{
          const p=portion(c.periodStart.toLocaleDateString("sv-SE",{timeZone:"Europe/Paris"}),c.periodEnd.toLocaleDateString("sv-SE",{timeZone:"Europe/Paris"}),year,cents(c.amount));
          return <div key={c.id} className={box} id={"charge-"+c.id}>
            <Link className="underline" href={"/charges/"+c.id}>{c.description} · {euro(cents(c.amount))} · {c.isPaid?"réglée":"paiement à vérifier"}</Link>
            {p&&<p>{p.covered===p.days?"Exercice complet":"À cheval sur plusieurs exercices"} · {p.covered}/{p.days} jours · proposition {euro(p.share)}</p>}
            {charges.some(other=>other.id!==c.id&&cents(other.amount)===cents(c.amount))&&<p>Même valeur sur une autre dépense. Rapprochement incertain, montants conservés.</p>}
            {c.proofs.length?c.proofs.map(id=><a className="block underline" key={id} href={visible.some(d=>d.id===id)?"#doc-"+id:"/baux/revue?societe="+encodeURIComponent(s)+"&piece="+encodeURIComponent(id)}>Justificatif · {docs.find(x=>x.id===id)?.name}</a>):"Justificatif à retrouver"}
          </div>;
        })}
        {selectedSite.total!==null&&<p>Ensemble de la copropriété · {selectedSite.sum} / {selectedSite.total} tantièmes. {selectedSite.sum!==selectedSite.total&&"Écart à examiner avant toute répartition."}</p>}
        {selectedSite.lots.map(l=><Units key={l.id} label={l.number+" · "+l.lotType} value={l.units} reason={l.reason} total={selectedSite.total}/>)}
        <h2 className="text-lg font-semibold">Titulaires et provisions</h2>
        {desk.targets.filter(t=>(!only||changed.has("bail-"+t.id))&&t.lots.some(l=>l.buildingId===site)).map(t=>{
          const b=desk.balances.find(x=>x.id===t.id)!;
          return <section key={t.id} className={box}>
            <Link className="underline" href={"/baux/"+t.id+"/controle"}>{t.name} · Contrôle du bail entier</Link>
            {b.days.map(p=><p key={p.start}>{p.start} au {p.end} · {p.count} j · {p.kind}</p>)}
            {b.provisions.map((p,i)=><p key={i}>{p.name} · appelées {euro(p.called)} · versées au prorata {euro(p.paid)} · à justifier {euro(p.called-p.paid)}</p>)}
            {b.calls.map(i=><div key={i.id}><Link className="underline" href={"/facturation/"+i.id}>{i.name}</Link> · {i.label} · règlements {euro(i.paid)} · avoirs {euro(i.credit)} · solde {euro(i.balance)}
              {i.notes.map(n=><Link className="block underline" key={n.id} href={"/facturation/"+n.id}>Avoir déjà inclus · {n.invoiceNumber}</Link>)}</div>)}
          </section>;
        })}
      </>}
    </fieldset>
  </main>;
}
function Units({label,value,reason,total}:{label:string,value:number|null,reason:string,total:number|null}){
  const [typed,set]=useState("");
  return <label className="block">{label} · {reason||"tantièmes enregistrés "+value} · pièce source
    <input className={field} type="number" step="1" min="0" max={total??undefined} disabled={value===null} value={typed} onChange={e=>set(e.target.value)}/>
    <span aria-live="polite">{compareUnits(typed,value,total)}</span>
  </label>;
}
