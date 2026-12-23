"use server";

import {z} from "zod";
import {requireSocietyActionContext} from "@/lib/action-society";
import {runAfterResponse} from "@/lib/after-response";
import {prisma} from "@/lib/prisma";
import {syndicFiles} from "@/lib/syndic-links";

const id=z.string().min(1).max(128);
export async function startSyndicRun(societyId:string,input:unknown){
  try{
    const {userId}=await requireSocietyActionContext(societyId,{ minRole: "ADMIN_SOCIETE", module: "patrimoine", permission: "write" });
    const params=z.object({buildingId:id,revision:id,mode:z.enum(["test","manual"])}).parse(input);
    const {claimCollection}=await import("@/lib/syndic-job");
    const job=await claimCollection({...params,societyId,userId});
    if(!job)return {error:"Passage déjà en cours ou accès non disponible. Actualisez la fiche."};
    runAfterResponse("syndic.run",async()=>{
      try{await job.execute()}catch{console.error("[syndic] Résultat non enregistré")}
    });
    return {error:"",runId:job.runId};
  }catch{return {error:"Démarrage impossible. Vérifiez vos droits et l’activation du syndic."}}
}

const start=z.object({revision:z.string(),lease:z.string(),label:z.string(),mode:z.enum(["scheduled","manual","test"])});
const outcome=z.object({buildingId:id,ok:z.boolean(),message:z.string(),warnings:z.record(z.string(),z.number())});
const link=z.object({buildingId:id,documentId:id});
export async function syndicHistory(societyId:string,buildingId:string,cursor?:string){
  await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "charges", permission: "read" });
  id.parse(buildingId);
  const scope={societyId,entity:"SyndicRun",entityId:buildingId};
  if(!await prisma.building.findFirst({where:{societyId,id:buildingId},select:{id:true}}))throw Error("Immeuble indisponible");
  const before=cursor?await prisma.auditLog.findFirst({where:{...scope,id:z.string().uuid().parse(cursor)},select:{createdAt:true,id:true}}):null;
  if(cursor&&!before)throw Error("Actualisez le journal");
  const rows=await prisma.auditLog.findMany({
    where:{...scope,...(before?{OR:[{createdAt:{lt:before.createdAt}},{createdAt:before.createdAt,id:{lt:before.id}}]}:{})},
    orderBy:[{createdAt:"desc"},{id:"desc"}],take:11,select:{id:true,createdAt:true,details:true}
  });
  const page=rows.slice(0,10);
  const events=page.length?await prisma.auditLog.findMany({
    where:{societyId,entity:{in:["SyndicRunResult","SyndicRunDocument"]},entityId:{in:page.map(r=>r.id)}},
    orderBy:{createdAt:"asc"},select:{entity:true,entityId:true,details:true}
  }):[];
  const links=events.flatMap(e=>{
    const ref=link.safeParse(e.details);
    return e.entity==="SyndicRunDocument"&&ref.success&&ref.data.buildingId===buildingId?
      [{run:e.entityId,id:ref.data.documentId}]:[];
  });
  const files=links.length?await syndicFiles(societyId,undefined,{buildingId,ids:links.map(l=>l.id)}):[];
  const current=await prisma.syndicSource.findFirst({where:{societyId,buildingId},select:{revision:true,nextAt:true,resume:true}});
  return {next:rows.length>10?page[9]!.id:null,items:page.map(row=>{
    const info=start.parse(row.details);
    const parsed=outcome.safeParse(events.find(e=>e.entityId===row.id&&e.entity==="SyndicRunResult")?.details);
    const result=parsed.success&&parsed.data.buildingId===buildingId?parsed.data:null;
    const pending=!result&&current?.revision===info.revision&&current.nextAt.toISOString()===info.lease&&
      current.nextAt.getTime()>Date.now()&&["testing","reading","running"].includes(current.resume);
    return {id:row.id,mode:info.mode,label:info.label,date:row.createdAt.toLocaleString("fr-FR",{timeZone:"Europe/Paris"}),pending,
      ok:result?.ok??false,message:result?.message??(pending?"En cours…":"Passage interrompu sans résultat confirmé."),
      warnings:Object.entries(result?.warnings??{}).map(([reason,n])=>reason+" ("+n+")"),
      documents:files.filter(f=>links.some(l=>l.run===row.id&&l.id===f.documentId)).map(f=>({id:f.documentId,name:f.document.fileName}))
    };
  })};
}
