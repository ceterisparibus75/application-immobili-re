"use client";
import {useConfirm} from "@/components/ui/confirm-dialog";
import {useState,useTransition} from "react";
import {useRouter} from "next/navigation";
import {Button} from "@/components/ui/button";
import {applyPowimoNotices,configureCollection,assignEvidence,savePortal} from "@/actions/syndic";
import {matchesReference} from "@/lib/syndic-automatic";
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
        if(!result.error)router.refresh();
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
      if(next && !await confirm({title:"Associer cet extranet à l’immeuble ?",description:next.url+" · Tout accès automatique existant sera révoqué."}))return;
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

export function Automatic({societyId,buildingId,revision,enabled,label,address,paused}:{paused:boolean;address:string;revision:string;enabled:boolean;label:string}&Context){
  const confirm=useConfirm();
  const {busy,run,status}=useTask();
  const target={buildingId,revision};
  const [invalid,setInvalid]=useState(false);
  return <div className="mt-2 space-y-2">
    {enabled&&paused&&label===portals.find(p=>p.id==="ndf")?.name&&<Button variant="outline" disabled={busy} onClick={async()=>{
      if(await confirm({title:"Utiliser l’identifiant des deux appels ?",description:"Confirmez que le mot de passe enregistré correspond à cet identifiant extranet. MyGestia remplacera l’identifiant et programmera la collecte pour cet immeuble."}))
        run(()=>applyPowimoNotices(societyId,{...target,consent:true}),"Identifiant des appels enregistré. Collecte programmée.");
    }}>Utiliser l’identifiant des appels</Button>}
    {enabled&&<Button variant="outline" disabled={busy} onClick={async()=>{
      if(await confirm({title:"Révoquer la collecte ?",description:"Les identifiants seront supprimés. Les PDF déjà archivés seront conservés."}))
        run(()=>configureCollection(societyId,{...target,access:null}),"Accès supprimé.");
    }}>Révoquer l’accès</Button>}
    <details>
      <summary className="cursor-pointer font-medium text-primary">{enabled?"Remplacer l’accès et relancer":"Activer la collecte automatique"}</summary>
      <form className="mt-3 grid gap-3 md:grid-cols-2" autoComplete="off" onSubmit={e=>{
        e.preventDefault();
        const form=e.currentTarget;
        const data=new FormData(form);
        const reference=String(data.get("reference")??"");
        if(!matchesReference(reference,reference)){
          setInvalid(true);
          form.querySelector<HTMLInputElement>('[name="reference"]')?.focus();
          return;
        }
        setInvalid(false);
        run(async()=>{
          const result=await configureCollection(societyId,{...target,access:{
            consent:data.has("consent"),login:data.get("login"),password:data.get("password"),reference
          }});
          if(!result.error)form.reset();
          return result;
        },"Accès enregistré. Premier contrôle programmé.");
      }}>
        <p className="md:col-span-2">Accès à {label} chiffré sur le serveur. Utilisez un compte autorisé à consulter cette copropriété. Un code de sécurité ou un changement du portail peut suspendre la collecte.</p>
        <label>Identifiant du syndic<input className="mt-1 w-full rounded border bg-background p-2" name="login" required maxLength={254}/></label>
        <label>Mot de passe du syndic<input className="mt-1 w-full rounded border bg-background p-2" name="password" type="password" autoComplete="new-password" required maxLength={512}/></label>
        <label className="md:col-span-2">Référence unique de cet immeuble sur les PDF (au moins 6 caractères dont un chiffre)
          <input className="mt-1 w-full rounded border bg-background p-2" name="reference" defaultValue={matchesReference(address,address)?address:""} aria-invalid={invalid} onChange={()=>setInvalid(false)} maxLength={120} placeholder="Référence de copropriété ou adresse exacte avec numéro"/>
        </label>
        <p className="md:col-span-2 text-muted-foreground">Vérifiez que cette adresse figure sur les PDF du syndic ou remplacez-la par la référence de copropriété.</p>
        {invalid&&<p role="alert" className="md:col-span-2 text-destructive">La référence doit contenir au moins six lettres ou chiffres, dont un chiffre. Les espaces et la ponctuation ne comptent pas.</p>}
        <label className="md:col-span-2"><input name="consent" type="checkbox" required/> Je confirme que le syndic autorise la collecte automatisée et j’autorise MyGestia à conserver cet accès chiffré pour cet immeuble.</label>
        <Button type="submit" disabled={busy}>{busy?"Enregistrement…":"Enregistrer et programmer le premier passage"}</Button>
      </form>
    </details>
    {status}
  </div>;
}
