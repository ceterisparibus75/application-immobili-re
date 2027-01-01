"use client";

import {useRef,useState} from "react";
import {useRouter} from "next/navigation";
import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {formatFileSize} from "@/lib/file-size";
import {parseInsuranceExpiry} from "@/lib/tenant-insurance";
import {fileIssue} from "./receipt";

export function InsuranceUploadForm({previous}:{previous?:string|null}){
  const router=useRouter();
  const picker=useRef<HTMLInputElement>(null);
  const lock=useRef(false);
  const [file,setFile]=useState<File|null>(null);
  const [date,setDate]=useState("");
  const [review,setReview]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [receipt,setReceipt]=useState("");
  const [uncertain,setUncertain]=useState(false);
  const expiry=parseInsuranceExpiry(date);
  function select(next:File|null){
    if(lock.current)return;
    const issue=next?fileIssue(next):"";
    setFile(issue?null:next);setDate("");setReview(false);setError(issue);
    if(picker.current)picker.current.value="";
  }
  async function submit(e:React.FormEvent){
    e.preventDefault();
    if(!file || lock.current || uncertain || receipt)return;
    const checked=parseInsuranceExpiry(date);
    if(!checked.ok){setReview(false);setError(checked.error);return;}
    if(!review){setReview(true);return;}
    lock.current=true;setBusy(true);setError("");
    const controller=new AbortController();
    const timer=setTimeout(()=>controller.abort(),45000);
    try{
      const data=new FormData();
      data.append("file",file);data.append("expiresAt",date);
      const response=await fetch("/api/portal/upload-insurance",{method:"POST",body:data,signal:controller.signal});
      if(response.status===401 || response.status===403){
        setError("Accès non confirmé. Reconnectez-vous au portail puis vérifiez votre dossier.");
        setReview(false);return;
      }
      if(response.status===400 || response.status===413){
        setError("Dépôt refusé. Vérifiez le contenu du PDF, sa taille et la date indiquée.");
        setReview(false);return;
      }
      if(!response.ok)throw new Error();
      const confirmation=await response.json();
      if(confirmation?.success!==true || confirmation.expiresAt!==checked.date.toISOString())throw new Error();
      setReceipt(date);setFile(null);setDate("");setReview(false);
    }catch{
      setUncertain(true);return;
    }finally{
      clearTimeout(timer);lock.current=false;setBusy(false);
    }
    router.refresh();
  }
  if(receipt)return <div className="space-y-2 rounded-md bg-muted p-4 text-sm">
    <p role="status">Attestation déposée · échéance enregistrée le {receipt.split("-").reverse().join("/")}.</p>
    <a className="underline" href="/portal/assurance">Consulter le dossier d’assurance</a>
  </div>;
  if(uncertain)return <div className="space-y-2 text-sm">
    <p role="alert">Dépôt non confirmé. Le fichier a pu être enregistré. Vérifiez la date et la pièce avant tout nouvel envoi.</p>
    <a className="underline" href="/portal/assurance">Vérifier mon attestation</a>
  </div>;
  return <form className="space-y-3" onSubmit={submit}>
    <fieldset disabled={busy} className="min-w-0 space-y-3">
      <legend className="sr-only">Attestation d’assurance</legend>
      <input ref={picker} type="file" accept=".pdf,application/pdf" aria-label="PDF de l’attestation"
        className="hidden" onChange={e=>{const f=e.target.files?.[0];if(f)select(f);}}/>
      <Button type="button" className="w-full" variant="outline" onClick={()=>picker.current?.click()}>
        {file?"Changer de PDF":"Choisir le PDF"}
      </Button>
      <p className="text-xs text-muted-foreground">PDF uniquement, 10 Mo maximum. Changer de fichier efface la date saisie.</p>
      {file && <div className="rounded border p-3 text-sm [overflow-wrap:anywhere]">
        <p>{file.name} · {formatFileSize(file.size)}</p>
        <button type="button" className="py-2 underline" onClick={()=>select(null)}>Retirer le fichier</button>
      </div>}
      <label className="block text-sm" htmlFor="insurance-expires-at">Date d’échéance de l’attestation</label>
      <Input id="insurance-expires-at" type="date" disabled={!file||busy} value={date} required
        aria-invalid={!!date&&!expiry.ok} aria-describedby="expiry-hint"
        onChange={e=>{setDate(e.target.value);setReview(false);setError("");}}/>
      <p id="expiry-hint" className="text-sm">{date&&!expiry.ok?expiry.error:"Reprenez la date « valable jusqu’au » figurant sur votre document."}</p>
      {file && expiry.ok && review && <div className="space-y-1 rounded bg-muted p-3 text-sm">
        <strong>Vérifiez votre dépôt avant envoi</strong>
        <p>Échéance choisie · {date.split("-").reverse().join("/")}. Ce dépôt remplace toute attestation précédente.</p>
        {previous && date<=previous && <p role="alert">La date choisie ne prolonge pas l’échéance enregistrée du {previous.split("-").reverse().join("/")}.</p>}
      </div>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <Button type="submit" className="w-full" disabled={busy||!file||!expiry.ok}>
        {busy?"Envoi en cours…":review?"Confirmer le dépôt":"Vérifier le dépôt"}
      </Button>
    </fieldset>
    <p role="status" className="text-sm">{busy?"Attendez la confirmation avant de quitter cette page.":""}</p>
  </form>;
}
