"use server";
import { syndicCategory } from "@/lib/document-classification";
import {confirmedNoticeLogin,powimoNotices} from "@/lib/syndic-powimo";
import {decrypt,encrypt} from "@/lib/encryption";
import {directAccount,allowedOrigins,matchesReference} from "@/lib/syndic-automatic";
import {randomUUID} from "node:crypto";
import {z} from "zod";
import {revalidatePath} from "next/cache";
import {requireSocietyActionContext} from "@/lib/action-society";
import {prisma} from "@/lib/prisma";
import {archiveChargeOriginal,archiveSyndicPdf} from "@/lib/charge-original";
import {runAfterResponse} from "@/lib/after-response";
import {extractAndStoreFullText} from "@/lib/document-fulltext";
import {classify,resolvePortal} from "@/lib/syndic-provider";
import {isBankDocument} from "@/lib/bank-document";

function refresh(){
  for(const path of ["/charges/syndics","/charges/suivi-annuel","/charges/comptes-rendus","/documents"])revalidatePath(path);
}

export async function savePortal(societyId:string,input:unknown){
  try{
    const {userId}=await requireSocietyActionContext(societyId,{ minRole: "ADMIN_SOCIETE", module: "patrimoine", permission: "write" });
    const {buildingId,revision,provider,url}=z.object({
      buildingId:z.string().min(1),revision:z.string(),provider:z.string(),url:z.string().max(512)
    }).parse(input);
    const portal=resolvePortal(provider,url);
    if(!portal)return {error:"Vérifiez l’adresse HTTPS du syndic. Utilisez la page d’accueil sans identifiant ni paramètres."};
    const updated=await prisma.$transaction(async tx=>{
      if(!await tx.building.findFirst({where:{id:buildingId,societyId,society:{isDemo:false}},select:{id:true}}))return false;
      const data={label:portal.name,portalUrl:portal.url,revision:randomUUID(),checkedAt:null,message:"",resume:"",position:0,page:1,account:null,company:null,tag:null,secret:null};
      if(revision){
        if(!(await tx.syndicSource.updateMany({where:{buildingId,societyId,revision},data})).count)return false;
      }else await tx.syndicSource.create({data:{...data,societyId,buildingId}});
      await tx.auditLog.create({data:{societyId,userId,entity:"SyndicSource",entityId:buildingId,
        action:revision?"UPDATE":"CREATE",details:{domain:new URL(portal.url).hostname}}});
      return true;
    });
    if(!updated)return {error:"Immeuble ou accès modifié. Actualisez la page."};
    refresh();
    return {error:""};
  }catch{return {error:"Enregistrement refusé. Vérifiez vos droits et actualisez la page."}}
}

const upload=z.object({
  buildingId:z.string().min(1),revision:z.string().min(1),
  fileName:z.string().trim().min(1).max(240).regex(/^[^/\\]+\.(pdf|jpg|jpeg|png)$/i),
  digest:z.string().regex(/^[a-f0-9]{64}$/),storagePath:z.string().max(512),
  channel:z.enum(["browser","folder","selection"])
});

export async function importSyndic(societyId:string,input:unknown,pdf?:FormData){
  let archive:Awaited<ReturnType<typeof archiveChargeOriginal>>|undefined;
  try{
    const {userId}=await requireSocietyActionContext(societyId,{ minRole: "GESTIONNAIRE", module: "patrimoine", permission: "write" });
    const {buildingId,revision,fileName,digest,storagePath,channel}=upload.parse(input);
    if(isBankDocument({fileName}))return {error:"Utilisez le circuit bancaire pour cette pièce."};
    const where={societyId,buildingId,revision,portalUrl:{not:null},building:{societyId,society:{isDemo:false}}};
    const source=await prisma.syndicSource.findFirst({where,select:{label:true,portalUrl:true}});
    if(!source?.portalUrl)return {error:"Actualisez l’immeuble et le syndic."};
    if(pdf){
      const file=pdf.get("file");
      if(!(file instanceof Blob)||file.size>3*1024*1024||storagePath)return {error:"Dépôt PDF invalide."};
      archive=await archiveSyndicPdf(societyId,buildingId,fileName,file,digest);
    }else archive=await archiveChargeOriginal(societyId,userId,{fileName,relativePath:"Syndic/"+fileName,storagePath},digest,buildingId);
    const {fields}=archive;
    const {kind,fiscalYear}=classify(fileName,[]);
    const id=await prisma.$transaction(async tx=>{
      const changed=await tx.syndicSource.updateMany({where,data:{revision}});
      if(!changed.count)throw Error("stale");
      if(await tx.syndicEvidence.findUnique({where:{buildingId_digest:{buildingId,digest}},select:{documentId:true}}))return null;
      const doc=await tx.document.create({data:{...fields,societyId,buildingId,category:syndicCategory(kind),description:"Pièce du syndic · "+source.label,
        userTags:["Syndic"],aiTags:[],syndicEvidence:{create:{societyId,buildingId,digest,kind,fiscalYear,
          remote:channel+"/"+new URL(source.portalUrl!).hostname}}},select:{id:true}});
      await tx.auditLog.create({data:{societyId,userId,entity:"Document",entityId:doc.id,action:"CREATE",
        details:{source:"Syndic",channel,sha256:digest,buildingId,kind,fiscalYear}}});
      return doc.id;
    });
    if(!id)return {error:"",duplicate:true};
    archive=undefined;
    if(fields.mimeType==="application/pdf")runAfterResponse("syndic.fulltext",()=>extractAndStoreFullText(id,fields.storagePath));
    return {error:"",duplicate:false};
  }catch{return {error:"Import non confirmé. Vérifiez la source et le fichier, puis réessayez."}}
  finally{if(archive)await archive.discardIfUnlinked().catch(()=>console.error("[syndic] Nettoyage GED à reprendre"))}
}

export async function assignEvidence(societyId:string,input:unknown){
  try{
    const {userId}=await requireSocietyActionContext(societyId,{ minRole: "GESTIONNAIRE", module: "patrimoine", permission: "write" });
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
      if(!changed.count)throw new Error("stale");
      await tx.document.updateMany({where:{id:documentId,societyId,buildingId,deletedAt:null,
        category:{in:["autre","appel_syndic","decompte_syndic","justificatif_syndic"]}},data:{category:syndicCategory(kind)}});
      await tx.auditLog.create({data:{societyId,userId,entity:"SyndicEvidence",entityId:documentId,action:"UPDATE",details:{buildingId,kind,fiscalYear:year,version}}});
    });
    refresh();
    return {error:""};
  }catch(e){return {error:e instanceof Error&&e.message==="stale"?"Pièce modifiée ou déjà liée à un relevé.":"Classement impossible."}}
}

export async function configureCollection(societyId:string,input:unknown){
  return saveCollection(societyId,input);
}

async function saveCollection(societyId:string,input:unknown,paused?:{nextAt:Date;checkedAt:Date|null}){
  let failure="Session expirée ou droits insuffisants. Reconnectez-vous comme administrateur de cette société.";
  try{
    const {userId}=await requireSocietyActionContext(societyId,{ minRole: "ADMIN_SOCIETE", module: "patrimoine", permission: "write" });
    failure="Vérifiez l’identifiant, le mot de passe, la référence et le consentement.";
    const {buildingId,revision,access}=z.object({
      buildingId:z.string().min(1),revision:z.string().min(1),
      access:z.object({consent:z.literal(true),login:z.string().trim().min(1).max(254),
        password:z.string().min(1).max(512),reference:z.string().trim().max(120).refine(v=>matchesReference(v,v))}).nullable()
    }).parse(input);
    failure="Accès non confirmé. Consultez la fiche avant de réessayer.";
    const where={societyId,buildingId,revision,building:{societyId,society:{isDemo:false}},...(paused?{...paused,resume:"paused",account:directAccount,portalUrl:"https://sqhndf.monespaceclient.immo/"}:{})};
    const source=await prisma.syndicSource.findFirst({where,select:{portalUrl:true}});
    if(!source || (access&&!allowedOrigins(source.portalUrl??"").length))return {error:"Portail incompatible ou modifié."};
    const next=randomUUID();
    failure="Chiffrement indisponible. Aucun accès modifié.";
    const secret=access?encrypt(JSON.stringify({...access,societyId,buildingId,revision:next,portalUrl:source.portalUrl})):null;
    failure="Enregistrement non confirmé. Vérifiez le statut de la collecte avant de réessayer.";
    await prisma.$transaction(async tx=>{
      const result=await tx.syndicSource.updateMany({where,data:{
        account:access?directAccount:null,secret,revision:next,position:0,page:1,resume:"",
        nextAt:new Date(),checkedAt:null,message:access?"Premier contrôle en attente":""
      }});
      if(!result.count)throw Error("stale");
      await tx.auditLog.create({data:{societyId,userId,entity:"SyndicSource",entityId:buildingId,
        action:"UPDATE",details:{collection:access?"activation":"revocation"}}});
    });
    const verified=await prisma.syndicSource.count({where:{societyId,buildingId,revision:next,
      account:access?directAccount:null,secret:access?{not:null}:null}});
    if(!verified)return {error:"Accès modifié ou enregistrement non confirmé. Actualisez la fiche."};
    refresh();
    return {error:""};
  }catch(error){return {error:error instanceof Error&&error.message==="stale"?"Accès modifié entre-temps. Actualisez la fiche.":failure}}
}

export async function applyPowimoNotices(societyId:string,input:unknown){
  try{
    await requireSocietyActionContext(societyId,{ minRole: "ADMIN_SOCIETE", module: "patrimoine", permission: "write" });
    const {buildingId,revision}=z.object({buildingId:z.string().min(1),revision:z.string().min(1),consent:z.literal(true)}).parse(input);
    const portalUrl="https://sqhndf.monespaceclient.immo/";
    const scope={societyId,buildingId,revision,portalUrl};
    const source=await prisma.syndicSource.findFirst({where:{...scope,account:directAccount,resume:"paused",
      building:{societyId,society:{isDemo:false}}},select:{secret:true,nextAt:true,checkedAt:true}});
    if(!source?.secret)return {error:"Accès non disponible ou collecte non suspendue."};
    const login=confirmedNoticeLogin(await powimoNotices(societyId,buildingId));
    if(!login)return {error:"Deux appels de fonds distincts et concordants sont nécessaires."};
    const access=JSON.parse(decrypt(source.secret));
    if(Object.entries(scope).some(([key,value])=>access[key]!==value))return {error:"Accès modifié. Actualisez la fiche."};
    if(access.login===login)return {error:"L’identifiant enregistré correspond déjà aux appels."};
    return await saveCollection(societyId,{buildingId,revision,access:{
      consent:true,login,password:access.password,reference:access.reference
    }},{nextAt:source.nextAt,checkedAt:source.checkedAt});
  }catch{return {error:"Modification Powimo impossible. Vérifiez les appels et les droits administrateur."}}
}
