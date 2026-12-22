"use client";
import {useConfirm} from "@/components/ui/confirm-dialog";
import {useState,useTransition} from "react";
import {useRouter} from "next/navigation";
import {Button} from "@/components/ui/button";
import {assignEvidence,savePortal} from "@/actions/syndic";
import {portals,suggestPortal,resolvePortal} from "@/lib/syndic-provider";

type Context={societyId:string;buildingId:string};
function useTask(){
  const [busy,start]=useTransition();
  const router=useRouter();
  const [message,set]=useState("");
  function run(action:()=>Promise<{error:string}>,success:string){
    set("");
    start(async()=>{
      try{
        const result=await action();
        set(result.error||success);
        router.refresh();
      }catch{set("Résultat non confirmé. Actualisez avant de réessayer.")}
    });
  }
  return {busy,run,status:<p role="status" className="text-sm">{busy?"Enregistrement…":message}</p>};
}

export function Controls({societyId,buildingId,revision,url,supplier}:{revision:string;url:string;supplier:string}&Context){
  const confirm=useConfirm();
  const {busy,run,status}=useTask();
  const [provider,choose]=useState(()=>url?(portals.find(p=>p.url===url)?.id??portals.find(p=>p.name===supplier)?.id??"custom"):suggestPortal(supplier));
  const choice=portals.find(p=>p.id===provider);
  return <details className="mt-3" open={!url}>
    <summary className="cursor-pointer text-primary">{url?"Modifier l’accès":"Associer le syndic"}</summary>
    <form className="mt-3 grid gap-3 md:grid-cols-2" onSubmit={async e=>{
      e.preventDefault();
      if(Array.from(document.querySelectorAll<HTMLElement>("[data-syndic-pending]")).some(el=>el.dataset.syndicPending===buildingId)){
        run(async()=>({error:"Arrêtez le suivi du dossier et archivez ou retirez les pièces en attente avant de changer de portail."}),"");
        return;
      }
      const value=String(new FormData(e.currentTarget).get("url")??"");
      const next=resolvePortal(provider,value);
      if(next && !await confirm({title:"Associer cet extranet à l’immeuble ?",description:next.url}))return;
      run(()=>savePortal(societyId,{buildingId,revision,provider,url:value}),"Accès enregistré.");
    }}>
      <label>Syndic<select required value={provider} onChange={e=>choose(e.target.value)} className="mt-1 block w-full rounded-md border bg-background p-2">
        <option value="">Choisir un syndic</option>{portals.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
      </select></label>
      {choice&&(choice.url?<p className="self-end break-all py-2">{choice.url}</p>:<label>Adresse officielle de l’agence<input key={provider} type="url" required name="url" defaultValue={supplier===choice.name?url:""} placeholder="https://…" className="mt-1 block w-full rounded-md border bg-background p-2"/></label>)}
      <Button disabled={busy||!choice}>Enregistrer l’accès</Button>{status}
    </form>
  </details>;
}
export function Assign({societyId,buildingId,documentId,version,kind,fiscalYear}:Context&{documentId:string;version:number;kind:string;fiscalYear:number|null}){
  const {busy,run,status}=useTask();
  return <form className="flex flex-wrap items-center gap-2" onSubmit={event=>{
    event.preventDefault();
    const data=new FormData(event.currentTarget);
    run(()=>assignEvidence(societyId,{buildingId,documentId,version,kind:data.get("kind"),fiscalYear:Number(data.get("year"))||null}),"Enregistré");
  }}>
    <select aria-label="Nature" className="rounded border bg-background p-2" name="kind" defaultValue={kind}>
      <option value="STATEMENT">Décompte</option><option value="PROOF">Justificatif</option><option value="CALL">Appel de fonds</option>
    </select>
    <input type="number" aria-label="Exercice" className="w-28 rounded border bg-background p-2" placeholder="Exercice" min="2000" max="2099" name="year" defaultValue={fiscalYear??""}/>
    <Button size="sm" variant="outline" disabled={busy}>Classer</Button>{status}
  </form>;
}
