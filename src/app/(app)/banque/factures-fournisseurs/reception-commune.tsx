import Link from "next/link";
import React from "react";
import {redirect} from "next/navigation";
import {revalidatePath} from "next/cache";
import {reviewFile} from "@/lib/reception-file";
import {receptionSession} from "@/lib/reception-session";
import {FileCommune} from "./file-commune";
const path="/banque/factures-fournisseurs";
export async function attribuer(form:FormData){
  "use server";
  const get=(name:string)=>String(form.get(name)??"");
  let done=false;
  try{
    done=!!await receptionSession((q,c)=>reviewFile(q,c,{digest:get("digest"),revision:get("revision"),
      mode:get("mode"),proof:get("proof"),society:get("society"),reason:get("reason")}));
  }catch{done=false}
  revalidatePath(path);
  revalidatePath("/a-traiter");
  return redirect(path+(done?"":"?attribution=verifier")+"#reception-commune");
}
export async function receptionCommune(active:string,compact=false){
  if(process.env.MG_SHARED_RECEIPTS!=="1")return null;
  try{
    const data=await receptionSession((q,c)=>c.active===active?reviewFile(q,c):Promise.resolve(null));
    if(!data)return null;
    if(compact)return <Link prefetch={false} className="underline text-sm" href={path+"#reception-commune"}>
      Réception commune · {data.items.filter(r=>!r.filing && (!r.assigned||r.reason)).length} pièce(s) à examiner</Link>;
    return <FileCommune data={data} submit={attribuer}/>;
  }catch{return <p role="status">Réception commune indisponible. Aucun relevé confirmé.</p>}
}
