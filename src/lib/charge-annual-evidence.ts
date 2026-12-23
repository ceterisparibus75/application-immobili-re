import {getOptionalSocietyActionContext} from "./action-society";
import {prisma} from "./prisma";
import {bankMetadata,isBankDocument} from "./bank-document";
import {maskIbansInText} from "./iban-text-mask";
import {calledProvisionInvoicesWhere,calledProvisionOfInvoice,invoicePaidRatio,roundMoney} from "@/actions/charge-shared";
import {CREDIT_NOTE_NOT_EMITTED_STATUSES} from "./invoice-outstanding";
import {bankCoverage,clauseExcerpts,statementCandidate} from "./charge-assistant";
import {parisMonthStart,formatDateFr} from "./paris-date";

type Scope={id:string;labels:string[];start:Date;end:Date};
export async function annualEvidence(societyId:string,year:number,scope:Scope[],buildingIds:string[]){
  const from=new Date(year,0,1),to=new Date(year,11,31);
  const leases=new Map(scope.map(s=>[s.id,{...s,called:0,paid:0,
    contracts:[] as {id:string;name:string;quotes:string[]}[],
    calls:[] as {id:string;name:string;provision:number;paid:number;bank:number;complete:boolean;outstanding:boolean;total:number;match?:{id:string;day:string}}[]}]));
  const buildings=new Map(buildingIds.map(id=>[id,{files:[] as {id:string;name:string}[]}]));
  let cursor:string|undefined;
  const canRead=await getOptionalSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "documents", permission: "read" });
  while(canRead){
    const batch=await prisma.document.findMany({
      where:{societyId,deletedAt:null,...(cursor?{id:{gt:cursor}}:{}),OR:[
        {leaseId:{in:scope.map(s=>s.id)},category:{in:["bail","avenant"]}},
        {buildingId:{in:buildingIds},leaseId:null,thirdPartyStatement:null,syndicEvidence:null,OR:[{fileName:{contains:String(year)}},{fullText:{contains:String(year)}},{description:{contains:String(year)}}]}
      ]},orderBy:{id:"asc"},take:40,
      select:{id:true,buildingId:true,leaseId:true,description:true,fullText:true,...bankMetadata,
        versions:{select:bankMetadata},parentDocument:{select:bankMetadata}}
    });
    for(const doc of batch){
      if(isBankDocument(doc))continue;
      const name=maskIbansInText(doc.fileName);
      if(doc.leaseId)leases.get(doc.leaseId)?.contracts.push({id:doc.id,name,quotes:clauseExcerpts(maskIbansInText(doc.fullText))});
      else if(doc.buildingId && statementCandidate([name,doc.description,doc.fullText].join(" "),year))
        buildings.get(doc.buildingId)?.files.push({id:doc.id,name});
    }
    if(batch.length<40)break;
    cursor=batch[batch.length-1]!.id;
  }
  const statements=await prisma.thirdPartyStatement.findMany({
    where:{societyId,buildingId:{in:buildingIds},type:"DECOMPTE_CHARGES",
      periodStart:{lt:parisMonthStart(year+1,1)},periodEnd:{gte:parisMonthStart(year,1)}},
    select:{id:true,buildingId:true,status:true,reference:true,thirdPartyName:true,periodStart:true,periodEnd:true}});
  const calls=await prisma.invoice.findMany({
    where:calledProvisionInvoicesWhere(societyId,scope.map(s=>s.id),from,to),
    orderBy:{periodStart:"asc"},
    select:{id:true,leaseId:true,invoiceNumber:true,invoiceType:true,creditNoteForId:true,periodStart:true,periodEnd:true,
      lines:{select:{label:true,totalHT:true}},totalTTC:true,isThirdPartyManaged:true,expectedNetAmount:true,
      creditNotes:{where:{societyId,invoiceType:"AVOIR",status:{notIn:[...CREDIT_NOTE_NOT_EMITTED_STATUSES]}},select:{totalTTC:true,status:true,invoiceType:true}},
      payments:{select:{amount:true,reconciliations:{where:{transaction:{bankAccount:{societyId}}},select:{amount:true,isValidated:true}}}}}
  });
  const open=calls.filter(i=>i.invoiceType==="APPEL_LOYER" && !i.payments.length && !i.creditNotes.length && !i.isThirdPartyManaged && i.totalTTC>0 && (i.invoiceNumber?.length??0)>=6);
  const transfers=open.length?await prisma.bankTransaction.findMany({
    where:{bankAccount:{societyId},isReconciled:false,reconciliations:{none:{}},amount:{in:[...new Set(open.map(i=>i.totalTTC))]},
      transactionDate:{gte:parisMonthStart(year,1),lt:parisMonthStart(year+2,1)}},
    select:{id:true,amount:true,transactionDate:true,label:true,reference:true}
  }):[];
  const proposals=new Map<string,typeof transfers>();
  const byNumber=new Map(open.map(i=>[i.invoiceNumber!.toUpperCase(),i]));
  for(const transfer of transfers){
    const tokens=new Set([transfer.label,transfer.reference].join(" ").toUpperCase().split(/[^A-Z0-9/-]+/));
    const hits=Array.from(tokens,t=>byNumber.get(t)).filter(i=>i?.totalTTC===transfer.amount);
    if(hits.length!==1)continue;
    const id=hits[0]!.id;
    proposals.set(id,[...(proposals.get(id)??[]),transfer]);
  }
  const ratios=new Map(calls.filter(i=>i.invoiceType!=="AVOIR").map(i=>[i.id,invoicePaidRatio(i)]));
  for(const i of calls){
    const row=leases.get(i.leaseId??"");
    if(!row)continue;
    const provision=calledProvisionOfInvoice(i,row.labels,row.start,row.end);
    if(!provision)continue;
    row.called+=provision;
    row.paid+=provision*(ratios.get(i.creditNoteForId??i.id)??0);
    const suggestions=proposals.get(i.id);
    const tx=suggestions?.length===1?suggestions[0]:undefined;
    row.calls.push({outstanding:(ratios.get(i.id)??1)<1,match:tx?{id:tx.id,day:formatDateFr(tx.transactionDate)}:undefined,id:i.id,name:i.invoiceNumber??i.invoiceType,provision:roundMoney(provision),total:i.totalTTC,...bankCoverage(i.payments)});
  }
  return {leases,buildings,statements};
}
