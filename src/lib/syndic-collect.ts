import { syndicCategory } from "@/lib/document-classification";
import {createHash} from "node:crypto";
import {prisma} from "./prisma";
import {archiveSyndicPdf} from "./charge-original";
import {classify} from "./syndic-provider";
import {isBankDocument} from "./bank-document";

type Destination = {societyId:string; buildingId:string; revision:string; portalUrl:string; nextAt:Date; runId:string};

// Le connecteur doit établir la correspondance avec l'immeuble avant tout téléchargement.
export async function collectPdf(destination:Destination,fileName:string,pdf:Blob,fullText:string){
  const {societyId,buildingId,portalUrl}=destination;
  if(!fileName || fileName.length>240 || isBankDocument({fileName}) || pdf.size>20*1024*1024)
    throw Error("Pièce hors périmètre");
  const where={societyId,buildingId,portalUrl,nextAt:destination.nextAt,revision:destination.revision,building:{societyId,society:{isDemo:false}}};
  const source=await prisma.syndicSource.findFirst({where,select:{label:true}});
  if(!source)throw Error("Source inactive");
  const digest=createHash("sha256").update(Buffer.from(await pdf.arrayBuffer())).digest("hex");
  const key={where:{buildingId_digest:{buildingId,digest}},select:{documentId:true}} as const;
  if(await prisma.syndicEvidence.findUnique(key))return "duplicate";
  const {kind,fiscalYear}=classify(fileName,[]);
  const archive=await archiveSyndicPdf(societyId,buildingId,fileName,pdf,digest);
  let linked=false;
  try{
    linked=await prisma.$transaction(async tx=>{
      // Même verrou que les imports interactifs et la révocation.
      const lock=await tx.syndicSource.updateMany({where,data:{revision:destination.revision}});
      if(!lock.count)throw Error("Source modifiée");
      if(await tx.syndicEvidence.findUnique(key))return false;
      const doc=await tx.document.create({data:{
        ...archive.fields,fullText,societyId,buildingId,category:syndicCategory(kind),description:"Pièce du syndic · "+source.label,
        userTags:["Syndic"],aiTags:[],syndicEvidence:{create:{
          societyId,buildingId,digest,kind,fiscalYear,remote:"auto/"+new URL(portalUrl).hostname
        }}
      },select:{id:true}});
      await tx.auditLog.create({data:{societyId,entity:"Document",entityId:doc.id,action:"CREATE",
        details:{source:"Syndic",channel:"auto",sha256:digest,buildingId,kind,fiscalYear}}});
      await tx.auditLog.create({data:{societyId,entity:"SyndicRunDocument",entityId:destination.runId,action:"CREATE",
        details:{documentId:doc.id,buildingId}}});
      return true;
    });
    return linked?"imported":"duplicate";
  }finally{
    if(!linked)await archive.discardIfUnlinked().catch(()=>console.error("[syndic] Nettoyage GED à reprendre"));
  }
}
