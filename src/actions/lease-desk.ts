"use server";

import {hasUnconfirmedSignatureSend} from "@/lib/signature-transitions";
import {createHash} from "node:crypto";
import {z} from "zod";
import {prisma} from "@/lib/prisma";
import {getOptionalSocietyActionContext as access} from "@/lib/action-society";
import {isActiveBauxSociety} from "@/lib/baux-society";
import {bankRelations,isBankDocument} from "@/lib/bank-document";
import {createClient} from "@supabase/supabase-js";
import {env} from "@/lib/env";
import {inspectPdfStream} from "@/lib/lease-pdf-stream";
import {extractSocietyStoragePath,isSocietyStoragePath} from "@/lib/society-storage";
import {parisMonthStart,toParisDayKey as date,addParisDays} from "@/lib/paris-date";
import {calledProvisionInvoicesWhere,fetchCalledProvisionsByHolder} from "@/actions/charge-shared";
import {families,unitReview,cents,calendar,linkDecision,proposedSlot,settlement} from "@/lib/lease-desk";
import {invoiceCreditedAmount,CREDIT_NOTE_NOT_EMITTED_STATUSES} from "@/lib/invoice-outstanding";

const id=z.string().min(1).max(150);
const scope=z.object({societyId:id,year:z.number().int().min(2000).max(2099)});
const stamp=(data:unknown)=>createHash("sha256").update(JSON.stringify(data)).digest("hex");
async function allowed(s:string,write=false){
  if(!await isActiveBauxSociety(s))return null;
  for(const feature of ["baux","charges","patrimoine","locataires","facturation","comptabilite"] as const)
    if(!await access(s,{module:feature,permission:"read",minRole:feature==="comptabilite"?"COMPTABLE":"GESTIONNAIRE"}))return null;
  if(write&&!await access(s,{module:"baux",permission:"write",minRole:"GESTIONNAIRE"}))return null;
  return access(s,{module:"documents",permission:write?"write":"read",minRole:"GESTIONNAIRE"});
}
const include={...bankRelations,syndicEvidence:true,versions:{select:{...bankRelations.versions.select,id:true,deletedAt:true,versionNumber:true},orderBy:{id:"asc" as const}}};
// Les textes OCR ne sont ni affichés ni utilisés pour le rapprochement.
const omit={fullText:true} as const;
const lotFields={id:true,buildingId:true,number:true,lotType:true} as const;
const targetFields={id:true,updatedAt:true,leaseNumber:true,tenantId:true,lot:{select:lotFields},
  leaseLots:{select:{lot:{select:lotFields}},orderBy:{lotId:"asc" as const}}} as const;
type Target={id:string,tenantId:string,updatedAt:Date,leaseNumber:string|null,lot:{id:string,buildingId:string,number:string,lotType:string},leaseLots:{lot:Target["lot"]}[]};
function target(t:Target){
  const lots=[t.lot,...t.leaseLots.map(l=>l.lot).filter(l=>l.id!==t.lot.id)];
  return {id:t.id,tenantId:t.tenantId,name:t.leaseNumber||t.lot.number,lots,stamp:stamp([t.id,t.tenantId,t.updatedAt,lots])};
}
function metadata(data:unknown,key:string){
  const raw=data&&typeof data==="object"?(data as Record<string,unknown>)[key]:null;
  return typeof raw==="number"&&Number.isFinite(raw)?raw:null;
}
export async function readDesk(input:unknown){
  const {societyId:s,year}=scope.parse(input);
  const ctx=await allowed(s);
  if(!ctx)return null;
  const from=parisMonthStart(year,1),until=parisMonthStart(year+1,1),to=addParisDays(until,-1);
  const buildings=await prisma.building.findMany({where:{societyId:s},orderBy:{id:"asc"},select:{id:true,name:true,
    lots:{select:lotFields,orderBy:{id:"asc"}},copropriete:{select:{societyId:true,totalTantiemes:true,lots:{select:{lotNumber:true,tantiemes:true},orderBy:{id:"asc"}}}}}});
  const leases=await prisma.lease.findMany({where:{societyId:s,deletedAt:null},orderBy:{id:"asc"},select:{...targetFields,startDate:true,endDate:true,exitDate:true,
    tenantHistories:{where:{societyId:s},orderBy:{id:"asc"},select:{tenantId:true,startDate:true,endDate:true}},chargeProvisions:{select:{label:true},orderBy:{id:"asc"}}}});
  const targets=leases.map(target).filter(t=>t.lots.every(l=>buildings.some(b=>b.id===l.buildingId)));
  const statements=await prisma.thirdPartyStatement.findMany({where:{societyId:s,periodStart:{lt:until},periodEnd:{gte:from},type:{in:["APPEL_FONDS","DECOMPTE_CHARGES"]}},
    orderBy:{id:"asc"},select:{id:true,updatedAt:true,buildingId:true,type:true,reference:true,periodStart:true,periodEnd:true,receivedDate:true,documentId:true,
      totalAmount:true,netAmount:true,paidAmount:true,paymentReference:true,lines:{select:{label:true,amount:true},orderBy:{id:"asc"}}}});
  const rawCharges=await prisma.charge.findMany({where:{societyId:s,periodStart:{lt:until},periodEnd:{gte:from}},orderBy:{id:"asc"},
    select:{id:true,description:true,invoiceUrl:true,extraInvoiceUrls:true,buildingId:true,statementId:true,amount:true,isPaid:true,periodStart:true,periodEnd:true,updatedAt:true}});
  const files=(await prisma.document.findMany({where:{societyId:s,deletedAt:null,OR:[{mimeType:"application/pdf"},{fileName:{endsWith:".pdf",mode:"insensitive"}}]},include,omit,orderBy:{id:"asc"}})).filter(d=>!isBankDocument(d));
  const filesById=new Map(files.map(f=>[f.id,f]));
  const latest=families(files);
  const statementByDoc=new Map(statements.map(st=>[st.documentId,st]));
  const lotSite=new Map(buildings.flatMap(b=>b.lots.map(l=>[l.id,b.id] as const)));
  const targetById=new Map(targets.map(t=>[t.id,t]));
  const docs=files.map(d=>{
    const parent=d.versionOf?filesById.get(d.versionOf):undefined;
    const root=parent??d;
    const current=latest(d);
    const unavailable=!current||root.versions.some(v=>!v.deletedAt&&!filesById.has(v.id)&&v.versionNumber>=(filesById.get(current)?.versionNumber??0));
    const ev=d.syndicEvidence?.societyId===s?d.syndicEvidence:null;
    const statement=statementByDoc.get(d.id);
    const path=extractSocietyStoragePath(d.storagePath||d.fileUrl,s);
    const lotId=d.lotId??root.lotId;
    const leaseId=d.leaseId??root.leaseId;
    const buildingId=d.buildingId||root.buildingId||(lotId&&lotSite.get(lotId))||ev?.buildingId||statement?.buildingId||statementByDoc.get(root.id)?.buildingId||(leaseId&&targetById.get(leaseId)?.lots[0]?.buildingId)||"";
    const period=statement?date(statement.periodStart):null;
    const slot=statement?(statement.type==="DECOMPTE_CHARGES"?"Annuel":"T"+Math.ceil(Number(period!.slice(5,7))/3)):proposedSlot(d.fileName,ev?.kind);
    const hint=d.fileName.match(/\b20\d\d\b/)?.[0];
    const exercise=statement?year:ev?.fiscalYear??(hint?Number(hint):null);
    const source=statement?"Relevé "+(statement.reference||statement.id):"GED · proposition";
    return {id:d.id,name:d.fileName,fileSize:d.fileSize,stamp:stamp(d),rootId:root.id,parent:parent?.fileName,unavailable,version:d.versionNumber,restricted:!!ev||!!d.storagePath?.includes("/reprise-interne-"),historical:unavailable||current!==d.id,
      buildingId,direct:!!d.buildingId,leaseId:d.leaseId,tenantId:d.tenantId,lotId:d.lotId,slot,exercise,source,
      created:date(d.createdAt),extracted:d.aiAnalyzedAt?date(d.aiAnalyzedAt):null,at:date(statement?.updatedAt||d.aiAnalyzedAt||d.createdAt),received:statement?date(statement.receivedDate):"",start:period,end:statement?date(statement.periodEnd):null,
      nominal:statement?.totalAmount??metadata(d.aiMetadata,"montant"),due:statement?.netAmount??metadata(d.aiMetadata,"net"),
      carry:metadata(d.aiMetadata,"report"),credit:metadata(d.aiMetadata,"credit"),digest:ev?.digest||"",
      sourceStamp:stamp([d,statement,root.id,current,buildingId,unavailable]),statementId:statement?.id,href:path?"/api/storage/view?path="+encodeURIComponent(path):""};
  });
  // Une dépense reste liée à la pièce effectivement retenue, même si une version plus récente existe.
  const docLinks=new Map(docs.map(d=>["/documents?documentId="+d.id,d.id]));
  const statementLinks=new Map(docs.filter(d=>d.statementId).map(d=>[d.statementId,d.id]));
  const charges=rawCharges.map(({invoiceUrl,extraInvoiceUrls,...row})=>{
    const ids=[invoiceUrl,...extraInvoiceUrls].map(url=>url&&docLinks.get(url));
    if(row.statementId)ids.push(statementLinks.get(row.statementId));
    const proofs=Array.from(new Set(ids.filter((v):v is string=>!!v)));
    return {...row,stamp:stamp([row,invoiceUrl,extraInvoiceUrls,proofs]),proofs};
  });
  const holders=await fetchCalledProvisionsByHolder(s,leases.filter(l=>l.startDate<until&&(l.exitDate||l.endDate)>=from).map(l=>({
    id:l.id,provisionLabels:l.chargeProvisions.map(p=>p.label),occupancy:{start:l.startDate>from?l.startDate:from,end:new Date(Math.min(+to,+(l.exitDate||l.endDate)))},
    holderOf:i=>i.tenantId
  })),from,to);
  const allCalls=await prisma.invoice.findMany({where:{...calledProvisionInvoicesWhere(s,leases.map(l=>l.id),from,to),invoiceType:"APPEL_LOYER"},
    orderBy:{id:"asc"},select:{id:true,periodStart:true,periodEnd:true,invoiceNumber:true,leaseId:true,totalTTC:true,payments:{select:{amount:true,reference:true},orderBy:{id:"asc"}},
      creditNotes:{where:{societyId:s,invoiceType:"AVOIR",status:{notIn:[...CREDIT_NOTE_NOT_EMITTED_STATUSES]}},select:{id:true,invoiceNumber:true,totalTTC:true},orderBy:{id:"asc"}}}});
  const invoices=allCalls.filter(i=>i.periodStart&&i.periodEnd&&date(i.periodStart)<=year+"-12-31"&&date(i.periodEnd)>=year+"-01-01");
  const tenants=await prisma.tenant.findMany({where:{societyId:s},select:{id:true,firstName:true,lastName:true,companyName:true}});
  const balances=targets.map(t=>{
    const l=leases.find(l=>l.id===t.id)!;
    const h=holders.get(t.id);
    return {id:t.id,stamp:stamp([l,invoices.filter(i=>i.leaseId===t.id)]),days:calendar(year,date(l.startDate),date(l.exitDate||l.endDate),l.tenantHistories.map(x=>({start:date(x.startDate),end:x.endDate?date(x.endDate):year+"-12-31"}))),
      provisions:Array.from(h?.rawByTenant??[]).map(([key,v])=>{
        const tenant=tenants.find(t=>t.id===key);
        return {name:tenant?.companyName||[tenant?.firstName,tenant?.lastName].join(" ").trim()||"Titulaire à confirmer",called:cents(v),paid:cents(h!.paidRawByTenant.get(key)||0)};
      }),
      calls:invoices.filter(i=>i.leaseId===t.id).map(i=>{
        const paid=i.payments.reduce((a,p)=>a+cents(p.amount),0);
        const credit=cents(invoiceCreditedAmount(i));
        const grouped=i.payments.some(p=>p.reference&&invoices.some(j=>j.id!==i.id&&j.payments.some(q=>q.reference===p.reference)));
        return {id:i.id,name:i.invoiceNumber,paid,credit,notes:i.creditNotes,...settlement(cents(i.totalTTC),paid,credit,grouped)};
      })};
  });
  const sites=buildings.map(b=>{
    const review=unitReview(b.copropriete?.societyId===s?b.copropriete:null,b.lots.map(l=>l.number));
    return {id:b.id,name:b.name,total:review.total,sum:review.sum,
      lots:b.lots.map(l=>({...l,...review.lookup(l.number)}))};
  });
  const entries=statements.map(x=>({...x,stamp:stamp(x),paymentReference:undefined,shared:!!x.paymentReference&&statements.some(y=>y.id!==x.id&&y.paymentReference===x.paymentReference)}));
  const data={sites,targets,balances,docs,entries,charges};
  return {...data,revision:stamp(data),owner:stamp([s,ctx.userId])};
}
export async function verifyDesk(input:unknown){
  const {societyId,year,revision,ids}=scope.extend({revision:id,ids:z.array(id).min(1).max(100)}).parse(input);
  const current=await readDesk({societyId,year});
  if(!current||current.revision!==revision)return null;
  const results:Record<string,string>={};
  const url=env.NEXT_PUBLIC_SUPABASE_URL;
  const keyStorage=env.SUPABASE_SERVICE_ROLE_KEY;
  if(!url||!keyStorage)return results;
  const bucket=createClient(url,keyStorage).storage.from(env.SUPABASE_STORAGE_BUCKET??"documents");
  const scoped=new Map(current.docs.map(d=>[d.id,d]));
  for(const key of new Set(ids)){
    const row=scoped.get(key);
    if(!row?.href)continue;
    const path=new URL(row.href,"https://localhost").searchParams.get("path")!;
    if(!isSocietyStoragePath(path,societyId))continue;
    const digest=await inspectPdfStream(async signal=>{
      const {data,error}=await bucket.download(path,{}, {signal,cache:"no-store"}).asStream();
      return error?null:data;
    },row.fileSize);
    if(digest&&(!row.digest||row.digest===digest))results[key]=digest;
  }
  return (await readDesk({societyId,year}))?.revision===revision?results:null;
}
export async function attachDesk(input:unknown){
  const {societyId:s,rows,revision,year}=scope.extend({revision:id,rows:z.array(z.object({doc:id,lease:id,lot:id,source:id,target:id})).min(1).max(100)}).parse(input);
  const ctx=await allowed(s,true);
  if(!ctx||new Set(rows.map(r=>r.doc)).size!==rows.length||(await readDesk({societyId:s,year}))?.revision!==revision)return false;
  try{
    await prisma.$transaction(async tx=>{
      for(const row of rows){
        const d=await tx.document.findFirst({where:{id:row.doc,societyId:s,deletedAt:null,versionOf:null},include,omit});
        const l=await tx.lease.findFirst({where:{id:row.lease,societyId:s,deletedAt:null},select:targetFields});
        if(!d||!l||d.syndicEvidence||d.storagePath?.includes("/reprise-interne-")||isBankDocument(d)||d.versions.some(v=>!v.deletedAt)||stamp(d)!==row.source||target(l).stamp!==row.target||linkDecision(d,target(l),row.lot)!=="Confirmer")throw Error();
        if(await hasUnconfirmedSignatureSend(tx,{documentId:d.id}))throw Error();
        if(!await tx.lot.count({where:{id:row.lot,building:{societyId:s}}}))throw Error();
        const result=await tx.document.updateMany({where:{id:d.id,societyId:s,deletedAt:null,leaseId:d.leaseId,lotId:d.lotId,tenantId:d.tenantId},data:{leaseId:l.id,lotId:row.lot}});
        if(result.count!==1)throw Error();
        await tx.auditLog.create({data:{societyId:s,userId:ctx.userId,entity:"Document",entityId:d.id,action:"UPDATE",details:{oldLease:d.leaseId,oldLot:d.lotId,leaseId:l.id,lotId:row.lot}}});
      }
    },{isolationLevel:"Serializable"});
    return true;
  }catch{return false;}
}
