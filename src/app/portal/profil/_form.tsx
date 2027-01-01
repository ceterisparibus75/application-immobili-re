"use client";

import {useRef, useState} from "react";
import {updatePortalTenantContact} from "@/actions/portal-tenant";
import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {Textarea} from "@/components/ui/textarea";

type Contact = {phone:string; mobile:string; address:string};
const fields = ["phone","mobile","address"] as const;

export function ProfileContactForm({phone,mobile,address,company=false}:Contact & {company?:boolean}) {
  const [saved,setSaved]=useState<Contact>({phone,mobile,address});
  const [draft,setDraft]=useState(saved);
  const [busy,setBusy]=useState(false);
  const [review,setReview]=useState(false);
  const [message,setMessage]=useState("");
  const [failure,setFailure]=useState("");
  const lock=useRef(false);
  const labels={phone:"Téléphone fixe",mobile:"Mobile",address:company?"Adresse de la société":"Adresse personnelle"};
  const changed=fields.filter(k=>draft[k].trim()!==saved[k].trim());
  function problem(k:keyof Contact){
    if(!changed.includes(k)) return "";
    const value=draft[k].trim();
    if(!value) return "Ce champ ne peut pas être supprimé ici. Rétablissez sa valeur ou indiquez son remplacement.";
    if(/[<>]/.test(value)) return "Retirez les chevrons.";
    if(value.length>(k==="address"?500:40)) return "La longueur maximale est dépassée.";
    return "";
  }
  function edit(next:Contact){
    setDraft(next);setReview(false);setFailure("");setMessage("");
  }
  async function submit(e:React.FormEvent){
    e.preventDefault();
    if(lock.current || !changed.length || changed.some(problem)) return;
    if(!review){setReview(true);return;}
    const patch:Partial<Contact>={};
    for(const k of changed) patch[k]=draft[k].trim();
    lock.current=true;setBusy(true);setFailure("");
    try{
      const response=await updatePortalTenantContact(patch);
      if(response?.success!==true){
        setFailure("Modification non confirmée. Vérifiez vos coordonnées dans le portail avant de réessayer.");
        return;
      }
      const updated={...saved,...patch};
      setSaved(updated);setDraft(updated);setReview(false);
      setMessage("Coordonnées enregistrées · "+changed.map(k=>labels[k]).join(", "));
    }catch{
      setFailure("Réponse interrompue. Vérifiez la fiche avant de renouveler la demande.");
    }finally{
      lock.current=false;setBusy(false);
    }
  }
  return <form className="space-y-4 rounded-xl border bg-card p-4" onSubmit={submit}>
    <h2 className="font-semibold">Mes coordonnées</h2>
    <p className="text-sm text-muted-foreground">Seuls les champs modifiés seront envoyés. La première étape permet de les relire.</p>
    <fieldset disabled={busy} className="min-w-0 space-y-4">
      {fields.map(k=>{
        const error=problem(k);
        const attrs={id:k,value:draft[k],"aria-invalid":!!error,"aria-describedby":k+"-hint",
          onChange:(e:React.ChangeEvent<HTMLInputElement|HTMLTextAreaElement>)=>edit({...draft,[k]:e.target.value})};
        return <div key={k} className="space-y-1">
          <label htmlFor={k} className="text-sm font-medium">{labels[k]}</label>
          {k==="address"?<Textarea {...attrs} autoComplete="street-address" rows={3}/>:
            <Input {...attrs} type="tel" autoComplete={k==="mobile"?"mobile tel":"home tel"}/>}
          <div className="flex flex-wrap items-center justify-between gap-1">
            <span id={k+"-hint"} className="text-xs">{draft[k].trim().length} / {k==="address"?500:40}
              {error && <span className="block text-destructive" role="alert">{error}</span>}</span>
            {draft[k]!==saved[k] && <button className="py-2 text-sm underline" type="button"
              onClick={()=>edit({...draft,[k]:saved[k]})}>Rétablir · {labels[k]}</button>}
          </div>
        </div>;
      })}
      {review && <section className="space-y-2 rounded bg-muted p-3 text-sm [overflow-wrap:anywhere]">
        <h3 className="font-medium">Vérifiez les changements</h3>
        {changed.map(k=><div key={k} className="whitespace-pre-wrap">
          <strong>{labels[k]}</strong><p>Avant · {saved[k] || "Non renseigné"}</p><p>Après · {draft[k].trim()}</p>
        </div>)}
      </section>}
      {failure && <p role="alert" className="text-sm text-destructive">{failure}</p>}
      <Button type="submit" className="w-full" disabled={!changed.length || changed.some(problem) || busy}>
        {busy?"Enregistrement en cours…":review?"Confirmer les changements":"Vérifier les changements"}
      </Button>
      {changed.length>0 && <Button type="button" className="w-full" variant="outline" onClick={()=>edit(saved)}>Annuler les modifications</Button>}
      {failure && <a className="block underline" href="/portal/profil" target="_blank" rel="noopener noreferrer">Vérifier la fiche dans un nouvel onglet</a>}
    </fieldset>
    <p role="status" className="text-sm">{message || (changed.length?changed.length+" champ(s) modifié(s)":"Aucune modification en attente")}</p>
  </form>;
}
