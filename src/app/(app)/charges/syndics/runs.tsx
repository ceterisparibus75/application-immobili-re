"use client";

import {useEffect,useState} from "react";
import Link from "next/link";
import {useRouter} from "next/navigation";
import {History,Plug,RefreshCw} from "lucide-react";
import {Button} from "@/components/ui/button";
import {startSyndicRun,syndicHistory} from "@/actions/syndic-runs";

type Page=Awaited<ReturnType<typeof syndicHistory>>;
const titles={scheduled:"Collecte programmée",manual:"Synchronisation manuelle",test:"Test de connexion"};

export function Runs({societyId,buildingId,revision,enabled,admin,active}:{
  societyId:string;buildingId:string;revision:string;enabled:boolean;admin:boolean;active:boolean;
}){
  const router=useRouter();
  const [open,toggle]=useState(active);
  const [starting,setStarting]=useState(false);
  const [pending,track]=useState(active);
  const [history,setHistory]=useState<Page>();
  const [error,report]=useState("");
  const [refresh,reload]=useState(0);
  const [older,setOlder]=useState(false);
  const busy=starting||pending;
  useEffect(()=>{
    if(!open&&!pending)return;
    let cancelled=false;
    let timer:ReturnType<typeof setTimeout>;
    async function read(){
      try{
        const data=await syndicHistory(societyId,buildingId);
        if(cancelled)return;
        setHistory(data);
        const running=!!data.items[0]?.pending;
        if(running)timer=setTimeout(read,5000);
        if(pending&&!running)router.refresh();
        track(running);
      }catch{
        if(!cancelled){report("Historique indisponible. Actualisez pour vérifier le résultat.");track(false)}
      }
    }
    void read();
    return ()=>{cancelled=true;clearTimeout(timer)};
  },[open,pending,refresh,societyId,buildingId,router]);
  async function launch(mode:"test"|"manual"){
    setStarting(true);
    report("");
    try{
      const response=await startSyndicRun(societyId,{buildingId,revision,mode});
      if(response.error)report(response.error);
      else track(true);
    }catch{report("Démarrage non confirmé. Consultez l’historique avant de réessayer.")}
    finally{setStarting(false);toggle(true);reload(x=>x+1)}
  }
  async function more(){
    if(!history?.next)return;
    setOlder(true);
    try{
      const data=await syndicHistory(societyId,buildingId,history.next);
      setHistory(current=>current===history?{...data,items:[...history.items,...data.items]}:current);
    }catch{report("Impossible de charger la suite de l’historique.")}
    finally{setOlder(false)}
  }
  return <div className="mt-3 space-y-3">
    <div className="flex flex-wrap gap-2">
      {admin&&<>
        <Button type="button" variant="outline" disabled={!enabled||busy} onClick={()=>launch("test")}><Plug className="mr-2 size-4"/>Tester la connexion</Button>
        <Button type="button" disabled={!enabled||busy} onClick={()=>launch("manual")}><RefreshCw className="mr-2 size-4"/>Synchroniser maintenant</Button>
      </>}
      <Button type="button" variant="outline" aria-expanded={open} onClick={()=>toggle(!open)}><History className="mr-2 size-4"/>{open?"Masquer l’historique":"Historique"}</Button>
    </div>
    {admin&&enabled&&<p className="text-muted-foreground">Le test vérifie la connexion sans importer de fichier. Un échec suspend la collecte pour éviter les tentatives répétées.</p>}
    {admin&&!enabled&&<p className="text-muted-foreground">Activez la collecte pour tester cet accès et synchroniser les documents.</p>}
    <div role="status">{error||(busy?"Passage en cours. Vous pouvez fermer cette page.":"")}</div>
    {open&&<div className="rounded-lg border bg-background p-3">
      <div className="flex items-center justify-between"><strong>Historique des passages</strong>
        <button type="button" className="text-primary underline" onClick={()=>{report("");reload(x=>x+1)}}>Actualiser</button>
      </div>
      {!history&&!error&&<p>Chargement…</p>}
      {history?.items.length===0&&<p className="mt-2 text-muted-foreground">Aucun passage enregistré pour cet immeuble.</p>}
      {history?.items.map(r=><article key={r.id} className="mt-3 space-y-1 border-t pt-3">
        <div className="flex flex-wrap justify-between gap-1">
          <span className="font-medium">{titles[r.mode]} · {r.label}</span>
          <span className="text-muted-foreground">{r.date}</span>
        </div>
        <p className={r.pending||r.ok?"":"text-destructive"}>{!r.pending&&!r.ok&&"Échec · "}{r.message}</p>
        {r.warnings.map(w=><p key={w} className="text-muted-foreground">{w}</p>)}
        {r.documents.map(doc=><Link className="block break-words text-primary underline" key={doc.id} href={"/documents?documentId="+encodeURIComponent(doc.id)}>{doc.name}</Link>)}
      </article>)}
      {history?.next&&<Button type="button" className="mt-3" variant="outline" disabled={older||busy} onClick={more}>Passages précédents</Button>}
    </div>}
  </div>;
}
