"use client";
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { useSociety } from "@/providers/society-provider";

const key="baux:retour";
export function RememberList({societyId,query}:{societyId:string;query:string}){
  useEffect(()=>{
    try {sessionStorage.setItem(key,JSON.stringify({societyId,query:new URLSearchParams(Array.from(new URLSearchParams(query)).filter(([k])=>["q","page","taille","statut","type","immeuble","tri","ordre"].includes(k))).toString()}));} catch {}
  },[societyId,query]);
  return null;
}
export function LeaseReturn({societyId}:{societyId:string}){
  const router=useRouter();
  const {activeSociety}=useSociety();
  useEffect(()=>{
    if(activeSociety && activeSociety.id!==societyId)try{sessionStorage.removeItem(key);}catch{}
  },[activeSociety,societyId]);
  return <Link href="/baux" aria-label="Retour aux baux" onClick={e=>{
    if(activeSociety?.id!==societyId || e.metaKey || e.ctrlKey)return;
    try {
      const row=JSON.parse(sessionStorage.getItem(key) || "null");
      if(row?.societyId===societyId && row.query){
        e.preventDefault();router.push("/baux?"+new URLSearchParams(row.query));
      }
    } catch {}
  }}><ArrowLeft className="h-4 w-4"/></Link>;
}
