import {z} from "zod";
import {isDangerousFileContent,verifyDocumentMagicBytes} from "./document-upload-security";

export class SyncIssue extends Error {}
export class RejectedFile extends SyncIssue {}
export const access=z.object({
  account:z.string().trim().toUpperCase().regex(/^G-\d{1,15}(-\d{1,8})?$/),
  key:z.string().trim().regex(/^[!-~]{8,512}$/)
});
export type Access=z.infer<typeof access>;
const uid=z.number().int().positive().max(2147483647);
const company=z.object({companyUid:uid,name:z.string().min(1).max(240),companyType:z.string(),lastStatusKey:z.string().nullish(),
  portalRecords:z.array(z.object({active:z.boolean()})).nullish()});
const meta=z.object({documentUid:uid,companyUid:uid,tags:z.array(z.string()).nullish(),filename:z.string(),attachments:z.number().int().nonnegative().optional()});
const page=z.object({maxPages:z.number().int().nonnegative(),records:z.union([z.array(meta),z.record(meta).transform(x=>Object.values(x))])});
const attachment=z.object({attachmentUid:uid});
const base="https://api.getmyinvoices.com/accounts/v3";

async function read(auth:Access,path:string) {
  const res=await fetch(base+path,{headers:{"X-API-KEY":auth.key,"User-Agent":"MyGestia/1.0 "+auth.account},
    cache:"no-store",redirect:"error",signal:AbortSignal.timeout(12000)});
  if(!res.ok || !res.body)throw new SyncIssue(res.status===429?"Limite de lecture atteinte. Reprise différée.":"Accès refusé ou source indisponible. Vérifiez le compte et la clé.");
  const reader=res.body.getReader(), chunks:Uint8Array[]=[];
  let size=0;
  while(true){
    const {value,done}=await reader.read();
    if(done)break;
    size+=value.length;
    if(size>30*1024*1024){await reader.cancel();throw new RejectedFile("Réponse trop volumineuse. Importez cette pièce dans la GED.");}
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
}

export async function listSources(auth:Access){
  const who=z.object({accountId:z.string()}).parse(await read(auth,"/account"));
  if(who.accountId!==auth.account)throw new SyncIssue("La clé ne correspond pas au compte indiqué.");
  const sources=z.array(company).parse(await read(auth,"/companies?statusFilter=1&returnPortalRecords=1"));
  return sources.filter(s=>s.companyType!=="ONLINE_PORTAL" || s.portalRecords?.some(p=>p.active))
    .map(s=>({id:s.companyUid,name:s.name,portal:s.companyType==="ONLINE_PORTAL",status:s.lastStatusKey??""}));
}

export type Scope={company:number;tag:string};
export function checkScope(m:z.infer<typeof meta>,scope:Scope){
  if(m.companyUid!==scope.company || (scope.tag && !m.tags?.includes(scope.tag)))
    throw new SyncIssue("Source ou étiquette différente. Vérifiez le rattachement de l’immeuble.");
}
export async function listPage(auth:Access,scope:Scope,n:number){
  const filter=new URLSearchParams({companyFilter:String(scope.company),pageNumber:String(n),perPage:"5"});
  if(scope.tag)filter.set("tagFilter[]",scope.tag);
  const data=page.parse(await read(auth,"/documents?"+filter));
  data.records.forEach(m=>checkScope(m,scope));
  return data;
}

export function classify(name:string,tags:string[]){
  const text=name.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/[_-]/g," ");
  const call=/appels?\s+(?:de\s+)?(?:fonds|provisions?|charges)/.test(text);
  const statement=!call && !/decompte (de )?gestion/.test(text) && /decompte|regularisation|repartition (des )?charges|rg cc/.test(text);
  const years=new Set(tags.map(t=>/^exercice[ -](20\d\d)$/i.exec(t)?.[1]).filter(Boolean));
  if(!call)for(const m of text.matchAll(/(?:exercice|decompte(?: annuel)?(?: (?:de |des )?charges)?|regularisation(?: des charges)?|rg cc)\s*(20\d\d)(?!\d)/g))years.add(m[1]);
  const allYears=new Set(text.match(/20\d\d/g));
  const fiscalYear=!call && years.size===1 && [...allYears].every(y=>years.has(y))?Number([...years][0]):null;
  return {kind:call?"CALL":statement?"STATEMENT":"PROOF",fiscalYear};
}

export function decodeOriginal(name:string,content:string){
  const bytes=Buffer.from(content,"base64");
  const fileName=name.split(/[\\/]/).pop()?.replace(/[\x00-\x1f]/g,"").trim()??"";
  const mimeType=/\.pdf$/i.test(fileName)?"application/pdf":/\.png$/i.test(fileName)?"image/png":/\.jpe?g$/i.test(fileName)?"image/jpeg":null;
  if(!mimeType || fileName.length>240 || bytes.length>20*1024*1024 || !verifyDocumentMagicBytes(bytes,mimeType) || isDangerousFileContent(bytes))
    throw new RejectedFile("Format non pris en charge ou pièce invalide. Vérifiez la source.");
  return {fileName,mimeType,bytes};
}

export function exclusive(tags:string[],buildingId:string,rules:{buildingId:string;tag:string}[]){
  const matches=rules.filter(rule=>!rule.tag || tags.includes(rule.tag));
  return matches.length===1 && matches[0]?.buildingId===buildingId;
}

export async function* readBundle(auth:Access,scope:Scope,id:number,resume:string){
  const path="/documents/"+id;
  const {meta_data:m}=z.object({meta_data:meta}).parse(await read(auth,path+"?includeDocument=false&transactions=false"));
  checkScope(m,scope);
  if(m.documentUid!==id)throw new SyncIssue("Document différent de la sélection.");
  const tags=m.tags??[];
  const origin=classify(m.filename,tags);
  const last=resume.split("/");
  const after=last[0]===String(id)?Number(last[1]??0):-1;
  if(after<0){
    try{
      const data=z.object({meta_data:meta,fileContent:z.string()}).parse(await read(auth,path+"?includeDocument=true&transactions=false"));
      checkScope(data.meta_data,scope);
      if(data.meta_data.documentUid!==id || data.meta_data.filename!==m.filename || JSON.stringify(data.meta_data.tags??[])!==JSON.stringify(tags))throw new SyncIssue("Pièce modifiée pendant la collecte.");
      yield {...decodeOriginal(m.filename,data.fileContent),...origin,tags,remote:String(id)};
    }catch(error){
      if(!(error instanceof RejectedFile))throw error;
      yield {rejected:true,remote:String(id)} as const;
    }
  }
  if(m.attachments===0)return;
  const list=z.object({totalCount:z.number(),records:z.array(attachment)}).parse(await read(auth,path+"/attachments"));
  if(list.records.length!==list.totalCount || (m.attachments!=null && list.totalCount!==m.attachments))throw new SyncIssue("Liste de justificatifs incomplète. Nouvelle tentative prévue.");
  for(const a of list.records.sort((a,b)=>a.attachmentUid-b.attachmentUid)){
    if(a.attachmentUid<=after)continue;
    const remote=id+"/"+a.attachmentUid;
    try{
      const file=z.object({meta_data:attachment.extend({filename:z.string()}),fileContent:z.string()}).parse(await read(auth,path+"/attachments/"+a.attachmentUid));
      if(file.meta_data.attachmentUid!==a.attachmentUid)throw new SyncIssue("Justificatif différent de la sélection.");
      const own=classify(file.meta_data.filename,origin.fiscalYear?["exercice-"+origin.fiscalYear]:[]);
      yield {...decodeOriginal(file.meta_data.filename,file.fileContent),...own,tags,remote};
    }catch(error){
      if(!(error instanceof RejectedFile))throw error;
      yield {rejected:true,remote} as const;
    }
  }
}
