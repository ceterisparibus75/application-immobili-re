import {prisma} from "./prisma";
import {getOptionalSocietyActionContext} from "./action-society";
import {isBankDocument,bankMetadata} from "./bank-document";
import {maskIbansInText} from "./iban-text-mask";

export async function syndicFiles(societyId:string,years?:number[],selection?:{buildingId:string;ids:string[]}){
  if(!await getOptionalSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "documents", permission: "read" }))return [];
  const files=await prisma.syndicEvidence.findMany({
    where:{societyId,...(selection?{buildingId:selection.buildingId,documentId:{in:selection.ids}}:{}),...(years?{fiscalYear:{in:years},kind:{in:["STATEMENT","PROOF"]}}:{}),
      document:{societyId,building:{societyId},deletedAt:null}},
    select:{buildingId:true,documentId:true,kind:true,fiscalYear:true,version:true,document:{select:{
      ...bankMetadata,buildingId:true,parentDocument:{select:bankMetadata},versions:{select:bankMetadata},
      thirdPartyStatement:{select:{id:true}}
    }}},orderBy:{document:{createdAt:"desc"}}
  });
  return files.filter(f=>f.document.buildingId===f.buildingId && !isBankDocument(f.document))
    .map(({document,...f})=>({...f,document:{fileName:maskIbansInText(document.fileName),thirdPartyStatement:document.thirdPartyStatement}}));
}

export function reportBuildings(details:unknown,fallback:string){
  const snapshot=details as {buildingId?:unknown;buildings?:unknown}|null;
  const ids=new Set<string>();
  if(typeof snapshot?.buildingId==="string")ids.add(snapshot.buildingId);
  if(Array.isArray(snapshot?.buildings))for(const item of snapshot.buildings){
    if(typeof item?.buildingId==="string")ids.add(item.buildingId);
  }
  if(!ids.size)ids.add(fallback);
  return ids;
}
