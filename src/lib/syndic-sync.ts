import {createHash,randomUUID} from "node:crypto";
import {createClient} from "@supabase/supabase-js";
import {prisma} from "./prisma";
import {decrypt} from "./encryption";
import {env} from "./env";
import {encodeFolders} from "./document-folders";
import {documentFileHref} from "./document-current-version";
import {validateDocumentUploadMetadata} from "./document-upload-security";
import {exclusive,listPage,listSources,readBundle,RejectedFile,SyncIssue} from "./syndic-provider";
import type {SyndicSource} from "@/generated/prisma/client";

type Original={tags:string[];bytes:Buffer;fileName:string;mimeType:string;kind:string;fiscalYear:number|null;remote:string};
async function storeOriginal(source:SyndicSource,file:Original) {
  const {societyId,buildingId,revision}=source;
  const digest=createHash("sha256").update(file.bytes).digest("hex");
  const unique={buildingId_digest:{buildingId,digest}};
  if(await prisma.syndicEvidence.findUnique({where:unique,select:{documentId:true}}))return false;
  const folder=encodeFolders("Syndic/"+file.fileName);
  const storagePath="documents/"+societyId+"/buildings/"+buildingId+"/"+folder+"/"+randomUUID()+"."+file.fileName.split(".").pop()!.toLowerCase();
  const data={fileName:file.fileName,mimeType:file.mimeType,fileSize:file.bytes.length,storagePath,societyId};
  if(!validateDocumentUploadMetadata(data).ok || !env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY)
    throw new SyncIssue("Pièce ou stockage GED indisponible.");
  const bucket=createClient(env.NEXT_PUBLIC_SUPABASE_URL,env.SUPABASE_SERVICE_ROLE_KEY).storage.from(env.SUPABASE_STORAGE_BUCKET??"documents");
  const uploaded=await bucket.upload(storagePath,file.bytes,{contentType:file.mimeType,upsert:false});
  if(uploaded.error)throw new SyncIssue("Dépôt GED à reprendre.");
  try {
    await prisma.$transaction(async tx=>{
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"syndic:"+source.account+":"+source.company}))`;
      const rules=await tx.syndicSource.findMany({where:{account:source.account,company:source.company},select:{buildingId:true,tag:true}});
      if(!exclusive(file.tags,buildingId,rules))throw new RejectedFile("Plusieurs immeubles correspondent à cette pièce.");
      const current=await tx.$queryRaw<{buildingId:string}[]>`SELECT "buildingId" FROM "SyndicSource" WHERE "buildingId"=${buildingId} AND "societyId"=${societyId} AND revision=${revision} FOR UPDATE`;
      if(!current.length || !await tx.building.findFirst({where:{id:buildingId,societyId,society:{isDemo:false}},select:{id:true}}))throw new SyncIssue("Connexion modifiée.");
      const doc=await tx.document.create({data:{...data,buildingId,fileUrl:documentFileHref({storagePath,fileUrl:""}),
        category:"autre",description:"Import syndic · "+source.label,userTags:["Syndic"],aiTags:[],
        syndicEvidence:{create:{societyId,buildingId,remote:source.account+"/"+source.company+"/"+file.remote,
          digest,kind:file.kind,fiscalYear:file.fiscalYear}}},select:{id:true}});
      await tx.auditLog.create({data:{societyId,entity:"Document",entityId:doc.id,action:"CREATE",
        details:{source:"Syndic",buildingId,kind:file.kind,fiscalYear:file.fiscalYear}}});
    });
    return true;
  }catch(error){
    const stored=await prisma.document.findFirst({where:{storagePath,societyId},select:{id:true}});
    if(!stored)await bucket.remove([storagePath]);
    throw error;
  }
}

export function syncMessage(error:unknown){
  return error instanceof SyncIssue?error.message:"Lecture interrompue. Vérifiez la source et relancez la synchronisation.";
}

export async function syncBuilding(societyId:string,buildingId:string,manual=false){
  const where={societyId,buildingId,building:{societyId,society:{isDemo:false}}};
  const source=await prisma.syndicSource.findFirst({where});
  if(!source)return {error:"Connexion indisponible."};
  const now=new Date(),deadline=Date.now()+35000;
  const revision=randomUUID();
  const claim=await prisma.syndicSource.updateMany({where:{...where,revision:source.revision,
    OR:[{nextAt:{lte:now}},...(manual?[{NOT:{message:"Synchronisation en cours"}}]:[])]},
    data:{nextAt:new Date(Date.now()+300000),revision,message:"Synchronisation en cours"}});
  if(!claim.count)return {error:"Synchronisation déjà lancée."};
  let resume=source.resume,page=source.page,position=source.position,count=0,done=false,error="";
  const failed:string[]=[];
  try{
    const auth={account:source.account,key:decrypt(source.secret)};
    const connected=(await listSources(auth)).find(s=>s.id===source.company);
    if(!connected || connected.name!==source.label)throw new SyncIssue("Source modifiée ou inactive. Vérifiez le portail avant de reconnecter.");
    const result=await listPage(auth,source,page);
    const rules=await prisma.syndicSource.findMany({where:{account:source.account,company:source.company},select:{buildingId:true,tag:true}});
    items:while(position<result.records.length && Date.now()<deadline){
      const item=result.records[position]!;
      try{
        if(!exclusive(item.tags??[],buildingId,rules))throw new RejectedFile("Classement ambigu.");
        for await(const file of readBundle(auth,source,item.documentUid,resume)){
          if("rejected" in file)failed.push(file.remote);
          else if(await storeOriginal({...source,revision},file))count++;
          resume=file.remote;
          if(Date.now()>deadline)break items;
        }
      }catch(e){
        if(!(e instanceof RejectedFile))throw e;
        failed.push(String(item.documentUid));
      }
      resume="";
      position++;
    }
    if(position>=result.records.length){
      position=0;
      done=page>=result.maxPages;
      page=done?1:page+1;
    }
    if(failed.length)error="Format ou classement à vérifier. Documents "+failed.join(", ")+".";
  }catch(e){error=syncMessage(e)}
  const message=count+" nouvelle(s) pièce(s) · "+(error|| (done?"Lecture terminée":"Suite au prochain passage"));
  const updated=await prisma.syndicSource.updateMany({where:{societyId,buildingId,revision},
    data:{page,position,resume,checkedAt:new Date(),message,nextAt:new Date(Date.now()+(error?3600000:done?86400000:0))}});
  return updated.count?{error,message}:{error:"Connexion modifiée pendant la lecture."};
}
