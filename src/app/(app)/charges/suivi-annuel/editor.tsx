"use client";
import {useState} from "react";
import {useRouter} from "next/navigation";
import {Button} from "@/components/ui/button";
import {saveChargeReview} from "@/actions/charge-year";
import {reviewStates,paymentStates} from "@/lib/charge-year";

type Check = {targetDay:string|null;version:number; status:string; payment:string; reference:string; note:string; calledCents:number|null; adjustmentCents:number|null};
export function Editor({societyId,leaseId,year,review}:{societyId:string; leaseId:string; year:number; review:Check|null}) {
  const router=useRouter();
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState("");
  const input="block w-full rounded-md border bg-background px-3 py-2 mt-1";
  const euro=(v:number|null|undefined)=>v==null?"":(v/100).toFixed(2).replace(".",",");
  return <details className="mt-3 text-sm">
    <summary className="cursor-pointer font-medium text-primary">{review?"Modifier le contrôle":"Renseigner le contrôle"}</summary>
    <form className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4" onSubmit={async e=>{
      e.preventDefault();
      const values=Object.fromEntries(new FormData(e.currentTarget));
      setBusy(true);setMessage("");
      try {
        const result=await saveChargeReview(societyId,{...values,leaseId,fiscalYear:year,version:review?.version??0});
        if(result.error)setMessage(result.error);
        else {setMessage("Contrôle enregistré.");router.refresh()}
      }catch{setMessage("Enregistrement non confirmé. Actualisez la page avant de réessayer.")}
      finally{setBusy(false)}
    }}>
      <label>Date de suivi<input type="date" name="targetDay" className={input} defaultValue={review?.targetDay??""}/><small>Vide · 30 septembre {year+1}</small></label>
      <label>Traitement<select className={input} name="status" defaultValue={review?.status??"CHECK"}>
        {Object.entries(reviewStates).map(([v,label])=><option key={v} value={v} disabled={review?.status==="EXTERNAL"&&v!=="EXTERNAL"}>{label}</option>)}
      </select></label>
      <label>Provisions appelées (€)<input name="calledCents" className={input} defaultValue={euro(review?.calledCents)} placeholder="Non renseigné"/></label>
      <label>Régularisation émise (€)<input name="adjustmentCents" className={input} defaultValue={euro(review?.adjustmentCents)} placeholder="Avoir en négatif"/></label>
      <label>Pointage<select className={input} name="payment" defaultValue={review?.payment??"UNKNOWN"}>
        {Object.entries(paymentStates).map(([v,label])=><option key={v} value={v}>{label}</option>)}
      </select></label>
      <label className="sm:col-span-2">Factures, avoirs ou justificatifs<input name="reference" className={input} maxLength={500} defaultValue={review?.reference} placeholder="Références et dates"/></label>
      <label className="sm:col-span-2">Éléments vérifiés ou à obtenir<textarea name="note" className={input} rows={3} maxLength={2500} defaultValue={review?.note}/></label>
      <p className="sm:col-span-2 lg:col-span-4 text-xs text-muted-foreground">« Déjà régularisé » empêche définitivement un nouveau calcul sur ce bail pour cet exercice. Après vérification des clauses, de la répartition et du décompte définitif, consignez vos conclusions. Choisissez « Calcul autorisé » pour les appels internes seuls, sans montant externe ni pointage. En reprise externe, saisissez uniquement les provisions HT vérifiées de la période et leur référence. Un écart doit être résolu avant ce calcul.</p>
      <Button disabled={busy} type="submit">{busy?"Enregistrement…":"Enregistrer le contrôle"}</Button>
      <p role="status" className="sm:col-span-2">{message}</p>
    </form>
  </details>
}
