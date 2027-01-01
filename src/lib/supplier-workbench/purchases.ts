export type PurchaseRow = {
  ref:string; issuer:string; amount:number|null; currency:string; order:string|null; status:string;
  dueDay?:string|null; invoiceDay?:string|null; building?:string|null; id?:string;
};
export function searchKey(value:string) {
  return value.normalize("NFD").replace(/\p{M}/gu,"").toLowerCase().replace(/[^\p{L}\p{N}]+/gu," ").trim();
}
export function matches(value:string, query:string) {
  const key=searchKey(value);
  return searchKey(query).split(" ").every(part=>key.includes(part));
}
export function parisDay(date:Date){
  const parts=new Intl.DateTimeFormat("fr-FR",{timeZone:"Europe/Paris",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(date);
  return ["year","month","day"].map(type=>parts.find(p=>p.type===type)?.value).join("-");
}
const day=(v?:string|null)=>{
  if(!v||!/^\d{4}-\d{2}-\d{2}$/.test(v))return null;
  const n=Date.parse(v+"T00:00:00Z");
  return Number.isFinite(n)&&new Date(n).toISOString().slice(0,10)===v?n:null;
};
const display=(n:number)=>new Date(n).toISOString().slice(0,10).split("-").reverse().join("/");
export const purchaseChoices=["Ordres à contrôler","Échecs ou annulations","Échéance passée","Sous sept jours",
  "Dates à vérifier","Rejetées ou archivées","Montants à vérifier","Règlement indiqué"];
export function purchaseReview(p:PurchaseRow,today:string) {
  const tags:string[]=[], notes:string[]=[];
  const now=day(today), due=day(p.dueDay), invoice=day(p.invoiceDay);
  const closed=["REJECTED","ARCHIVED"].includes(p.status);
  const pending=p.order==="SUBMITTED"||p.order==="PENDING";
  const failed=p.order==="FAILED"||p.order==="CANCELLED";
  const paid=p.status==="PAID"||p.order==="CONFIRMED";
  if(closed){tags.push(purchaseChoices[5]);notes.push(p.status==="REJECTED"?"Rejetée, vérifier le motif":"Archivée");}
  if(pending){tags.push(purchaseChoices[0]);notes.push("Ordre à contrôler avant toute nouvelle instruction");}
  if(failed){tags.push(purchaseChoices[1]);notes.push(p.order==="FAILED"?"Échec à expliquer":"Annulation à confirmer");}
  if(paid){tags.push(purchaseChoices[7]);notes.push("Règlement indiqué, preuve à rapprocher");}
  if((closed&&(pending||paid))||(paid&&(failed||pending)))notes.push("Statuts contradictoires");
  if(!closed&&!pending&&!paid&&!failed)notes.push("Règlement à documenter");
  if(p.amount===null||!Number.isFinite(p.amount)||p.amount<=0||p.currency!=="EUR"){
    tags.push(purchaseChoices[6]);notes.push("Vérifier le montant, la devise ou un éventuel avoir");
  }
  if(invoice!==null)notes.push("Facture du "+display(invoice));
  if(due!==null)notes.push("Échéance du "+display(due));
  if(due===null||now===null||invoice===null||due<invoice) {
    tags.push(purchaseChoices[4]);notes.push("Dates à vérifier");
  } else if(!paid&&!closed&&!pending){
    const days=(due-now)/86400000;
    if(days<0){tags.push(purchaseChoices[2]);notes.push("Échéance passée de "+(-days)+" j");}
    else if(days<=7){tags.push(purchaseChoices[3]);notes.push(days===0?"Échéance aujourd’hui":"Échéance dans "+days+" j");}
  }
  const amount=p.amount!==null&&Number.isFinite(p.amount)?p.amount.toLocaleString("fr-FR")+" "+p.currency:"Montant inconnu";
  const href=p.id&&/^[a-zA-Z0-9_-]+$/.test(p.id)?"/banque/factures-fournisseurs/"+p.id:undefined;
  return {title:p.issuer+" · "+p.ref,detail:[amount,p.building,...notes].filter(Boolean).join(" · "),
    tags,href,action:"Ouvrir la fiche",priority:pending?0:failed?1:tags.includes(purchaseChoices[2])?2:tags.includes(purchaseChoices[3])?3:4};
}
