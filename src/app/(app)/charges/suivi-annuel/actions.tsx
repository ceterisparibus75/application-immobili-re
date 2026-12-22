"use client";
import {useConfirm} from "@/components/ui/confirm-dialog";
import {useState} from "react";
import {useRouter} from "next/navigation";
import {Button} from "@/components/ui/button";
import {autoRegularizeCharges} from "@/actions/charge-mutations";
import {reconcileWithInvoice} from "@/actions/bank-reconciliation-mutations";

export function Prepare({societyId,buildingId,year}:{societyId:string;buildingId:string;year:number}){
  const router=useRouter();
  const confirm=useConfirm();
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState("");
  return <div><Button size="sm" disabled={busy} onClick={async()=>{
    if(!await confirm({title:"Préparer ou remplacer les brouillons autorisés pour "+year+" ?",description:"Les baux multi-immeubles incluent tous leurs lots. Aucun envoi."}))return;
    setBusy(true);
    try{
      const result=await autoRegularizeCharges(societyId,{buildingId,fiscalYear:year,onlyReviewed:true,periodStart:year+"-01-01",periodEnd:year+"-12-31"});
      if(result.success && result.data){
        setMessage([result.data.regularizations+" brouillon(s) préparé(s)",...result.data.warnings].join(" · "));
        router.refresh();
      }else setMessage(result.error??"Calcul indisponible");
    }catch{setMessage("Calcul non confirmé. Actualisez pour vérifier les brouillons.")}
    finally{setBusy(false)}
  }}>{busy?"Calcul…":"Préparer les brouillons autorisés"}</Button><p role="status" className="mt-1 text-sm">{message}</p></div>
}

export function Match({societyId,invoiceId,transactionId,label,amount}:{amount:number;societyId:string;invoiceId:string;transactionId:string;label:string}){
  const router=useRouter();
  const confirm=useConfirm();
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState("");
  return <span><Button variant="outline" size="sm" disabled={busy} onClick={async()=>{
    if(!await confirm({title:"Enregistrer le règlement et rapprocher "+label+" ?"}))return;
    setBusy(true);
    try{
      const result=await reconcileWithInvoice(societyId,transactionId,invoiceId,amount);
      setMessage(result.success?"Rapprochement enregistré":result.error??"Rapprochement impossible");
      router.refresh();
    }catch{setMessage("Résultat non confirmé. Vérifiez la facture avant toute reprise.")}
    finally{setBusy(false)}
  }}>Rapprocher {label}</Button><span role="status">{message}</span></span>
}
