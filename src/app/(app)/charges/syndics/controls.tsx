"use client";
import {useConfirm} from "@/components/ui/confirm-dialog";
import {useState,useTransition} from "react";
import {useRouter} from "next/navigation";
import {Button} from "@/components/ui/button";
import {connectSyndic,inspectSources,manageSyndic,assignEvidence} from "@/actions/syndic";

const style="block mt-1 rounded-md border bg-background px-3 py-2 w-full";
type Option={id:number;name:string;portal:boolean;status:string};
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
  return {busy,run,status:<p role="status" className="text-sm">{busy?"Lecture en cours…":message}</p>};
}

export function Controls({societyId,buildingId,revision}:{revision?:string}&Context){
  const {busy,run,status}=useTask();
  const confirm=useConfirm();
  const [options,setOptions]=useState<Option[]>([]);
  if(revision)return <div className="flex flex-wrap items-center gap-2">
    <Button size="sm" disabled={busy} onClick={()=>run(()=>manageSyndic(societyId,buildingId,revision,"read"),"Lecture terminée.")}>Synchroniser maintenant</Button>
    <Button size="sm" variant="outline" disabled={busy} onClick={async()=>{
      if(await confirm({title:"Déconnecter cet immeuble et supprimer sa clé ?",description:"La collecte sera arrêtée. Les pièces restent dans la GED."}))
        run(()=>manageSyndic(societyId,buildingId,revision,"disconnect"),"Connexion supprimée.");
    }}>Déconnecter</Button>{status}</div>;
  return <details>
    <summary className="cursor-pointer font-semibold text-primary">Configurer la collecte</summary>
    <form className="mt-4 grid gap-3 text-sm sm:grid-cols-2" autoComplete="off" onSubmit={async event=>{
      event.preventDefault();
      const values=Object.fromEntries(new FormData(event.currentTarget));
      if(!options.length)run(async()=>{
        const result=await inspectSources(societyId,buildingId,values);
        setOptions(result.sources??[]);
        return {error:result.error||(!result.sources?.length?"Aucune source active. Vérifiez le portail chez GetMyInvoices.":"")};
      },"Sélectionnez la source dédiée à cet immeuble.");
      else {
        const chosen=options.find(s=>s.id===Number(values.company));
        if(chosen && await confirm({title:"Activer la collecte de cet immeuble ?",description:"Importer les documents et annexes de "+chosen.name+(values.tag?" portant l’étiquette "+values.tag:" sans filtre supplémentaire")+". La clé API sera conservée chiffrée."}))
          run(()=>connectSyndic(societyId,buildingId,{...values,company:chosen.id,name:chosen.name}),"Connecté.");
      }
    }}>
      <label>Compte GetMyInvoices<input name="account" className={style} required placeholder="G-… " onChange={()=>setOptions([])}/></label>
      <label>Clé API de lecture<input name="key" className={style} required type="password" autoComplete="new-password" onChange={()=>setOptions([])}/></label>
      {options.length>0&&<>
        <label>Source active<select className={style} name="company" required defaultValue=""><option value="">Choisir une source</option>
          {options.map(o=><option key={o.id} value={o.id}>{o.name} · {o.portal?"Portail":"Fournisseur"} #{o.id} {o.status}</option>)}</select></label>
        <label>Étiquette exacte de l’immeuble<input className={style} name="tag" placeholder="Facultative si la source est dédiée" maxLength={100}/></label>
        <label className="sm:col-span-2"><input type="checkbox" required/> Je confirme que cette sélection ne contient que les documents de cet immeuble. Si la source est partagée, j’ai appliqué une étiquette distincte.</label>
      </>}
      <Button disabled={busy}>{options.length?"Activer la synchronisation":"Vérifier et lister les sources"}</Button>{status}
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
