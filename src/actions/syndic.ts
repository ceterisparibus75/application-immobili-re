"use server";
import {randomUUID} from "node:crypto";
import {z} from "zod";
import {revalidatePath} from "next/cache";
import {requireSocietyActionContext} from "@/lib/action-society";
import {prisma} from "@/lib/prisma";
import {encrypt} from "@/lib/encryption";
import {access,listSources,listPage,SyncIssue} from "@/lib/syndic-provider";
import {syncBuilding,syncMessage} from "@/lib/syndic-sync";

async function admin(societyId:string,buildingId:string){
  const context=await requireSocietyActionContext(societyId,"ADMIN_SOCIETE");
  if(!buildingId || !await prisma.building.findFirst({where:{id:buildingId,societyId,society:{isDemo:false}},select:{id:true}}))
    throw new SyncIssue("Immeuble indisponible.");
  return context.userId;
}
function refresh(){
  for(const path of ["/charges/syndics","/charges/suivi-annuel","/charges/comptes-rendus","/documents"])revalidatePath(path);
}

export async function inspectSources(societyId:string,buildingId:string,input:unknown){
  try{
    await admin(societyId,buildingId);
    const auth=access.safeParse(input);
    if(!auth.success)return {error:"Vérifiez l’identifiant G-… et la clé API."};
    return {error:"",sources:await listSources(auth.data)};
  }catch(e){return {error:syncMessage(e)}}
}

const setup=access.extend({company:z.number().int().positive(),tag:z.string().trim().max(100),name:z.string().min(1)});
export async function connectSyndic(societyId:string,buildingId:string,input:unknown){
  try{
    const userId=await admin(societyId,buildingId);
    const auth=setup.parse(input);
    const {company,tag,account}=auth;
    const source=(await listSources(auth)).find(s=>s.id===company && s.name===auth.name);
    if(!source)throw new SyncIssue("Source indisponible.");
    await listPage(auth,auth,1);
    const secret=encrypt(auth.key);
    await prisma.$transaction(async tx=>{
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"syndic:"+account+":"+company}))`;
      if(await tx.syndicSource.findFirst({where:{OR:[{buildingId},{account,company,...(tag?{tag:{in:["",tag]}}:{})}]},select:{buildingId:true}}))
        throw new SyncIssue("Connexion déjà configurée ou périmètre commun à deux immeubles. Utilisez des étiquettes distinctes.");
      await tx.syndicSource.create({data:{buildingId,societyId,company,tag,account,secret,label:source.name,revision:randomUUID(),message:"Source vérifiée · première lecture programmée"}});
      await tx.auditLog.create({data:{societyId,userId,entity:"SyndicSource",entityId:buildingId,action:"CREATE",details:{company}}});
    });
    refresh();
    return {error:""};
  }catch(e){return {error:syncMessage(e)}}
}

export async function manageSyndic(societyId:string,buildingId:string,revision:string,mode:"read"|"disconnect"){
  try{
    const userId=await admin(societyId,buildingId);
    if(!revision)throw new SyncIssue("Actualisez les connexions.");
    if(mode==="read"){
      const result=await syncBuilding(societyId,buildingId,true);
      refresh();
      return result;
    }
    if(mode!=="disconnect")throw new SyncIssue("Action inconnue.");
    await prisma.$transaction(async tx=>{
      if(!(await tx.syndicSource.deleteMany({where:{societyId,buildingId,revision}})).count)throw new SyncIssue("Connexion modifiée. Actualisez la page.");
      await tx.auditLog.create({data:{societyId,userId,entity:"SyndicSource",entityId:buildingId,action:"DELETE"}});
    });
    refresh();
    return {error:""};
  }catch(e){return {error:syncMessage(e)}}
}

export async function assignEvidence(societyId:string,input:unknown){
  try{
    const {userId}=await requireSocietyActionContext(societyId,"GESTIONNAIRE");
    const {buildingId,documentId,version,kind,fiscalYear}=z.object({
      buildingId:z.string().min(1),documentId:z.string().min(1),version:z.number().int().positive(),
      kind:z.enum(["CALL","STATEMENT","PROOF"]),fiscalYear:z.number().int().min(2000).max(2099).nullable()
    }).parse(input);
    const year=kind==="CALL"?null:fiscalYear;
    await prisma.$transaction(async tx=>{
      await tx.$queryRaw`SELECT id FROM "Document" WHERE id = ${documentId} AND "societyId" = ${societyId} FOR NO KEY UPDATE`;
      const changed=await tx.syndicEvidence.updateMany({
        where:{societyId,buildingId,documentId,version,document:{buildingId,societyId,deletedAt:null,building:{societyId},thirdPartyStatement:null}},
        data:{kind,fiscalYear:year,version:{increment:1}}});
      if(!changed.count)throw new SyncIssue("Pièce modifiée ou déjà liée à un relevé.");
      await tx.auditLog.create({data:{societyId,userId,entity:"SyndicEvidence",entityId:documentId,action:"UPDATE",details:{buildingId,kind,fiscalYear:year,version}}});
    });
    refresh();
    return {error:""};
  }catch(e){return {error:syncMessage(e)}}
}
