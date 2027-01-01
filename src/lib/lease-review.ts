import { buildRentCallLines, rentCallParts } from "@/actions/invoice-shared";
import type { ExitInvoiceLease } from "./lease-exit-invoice";
import { getBillingPeriodContaining } from "./lease-exit-prorata";
import { monthsPerPeriod } from "./lease-periodicity";

export const isoDay=(date:Date)=>date.toISOString().slice(0,10);
export const euros=(n:number)=>n.toLocaleString("fr-FR",{style:"currency",currency:"EUR"});
export const cents=(amount:number)=>Math.round(amount*100);

export function checkedDay(s?:string){
  if(!s || !/^(19|20|21)\d\d-\d\d-\d\d$/.test(s)) return null;
  const d=new Date(s);
  return Number.isFinite(+d) && isoDay(d)===s ? d : null;
}

type Event={day:string; source:string; value:string};
export function timeline(events:Event[]){
  const ordered=[...events].sort((a,b)=>a.day.localeCompare(b.day)||a.source.localeCompare(b.source));
  return ordered.map((e,i)=>({...e, conflict:ordered[i-1]?.day===e.day || ordered[i+1]?.day===e.day}));
}

export async function forecast(lease:ExitInvoiceLease, date:Date) {
  const anchor=lease.billingAnchorMonth && lease.billingAnchorDay ?
    {month:lease.billingAnchorMonth,day:lease.billingAnchorDay}:null;
  const periods=[];
  let cursor=date;
  for(let n=0;n<12;n+=monthsPerPeriod(lease.paymentFrequency)){
    const {periodStart,periodEnd}=getBillingPeriodContaining(cursor,lease.paymentFrequency,anchor);
    const parts=rentCallParts(lease,periodStart,periodEnd,!!anchor);
    let rent=0,charges=0;
    const notes:string[]=[];
    for(const part of parts){
      const built=await buildRentCallLines({lease,prorated:part.prorated,periodStart,periodEnd,
        lotLabel:"Simulation",periodLabel:isoDay(periodStart),revisionsFromLease:true});
      rent+=cents(built.rentHT);charges+=cents(built.chargesHT);
      notes.push(...built.lines.map(l=>l.label));
    }
    periods.push({periodStart,periodEnd,rent:rent/100,charges:charges/100,notes});
    cursor=new Date(+periodEnd+86400000);
  }
  return periods;
}

type Call={totalHT:number;totalTTC:number;payments:{amount:number}[];creditNotes:{totalHT:number;totalTTC:number}[]};
export function reconcile(expected:number,calls:Call[]){
  const sum=(values:number[])=>values.reduce((n,v)=>n+cents(v),0)/100;
  const gross=sum(calls.map(c=>c.totalHT));
  const credits=calls.flatMap(c=>c.creditNotes);
  const credit=sum(credits.map(c=>Math.abs(c.totalHT)));
  const collected=sum(calls.flatMap(c=>c.payments.map(p=>p.amount)));
  return {gross,credit,collected,delta:sum([gross,-credit,-expected]),
    unpaid:sum([...calls.map(c=>c.totalTTC),...credits.map(c=>-Math.abs(c.totalTTC)),-collected])};
}

type Room={name:string;condition:string;notes:string|null;_count:{photos:number}};
export function compareRooms(before:Room[],after:Room[]){
  const index=(rooms:Room[])=>{
    const result=new Map<string,Room>();
    for(const room of rooms){
      const name=room.name.trim().toLocaleLowerCase("fr");
      let key=name,i=1;
      while(result.has(key))key=name+" ("+(++i)+")";
      result.set(key,room);
    }
    return result;
  };
  const a=index(before),b=index(after);
  return Array.from(new Set([...a.keys(),...b.keys()]),key=>{
    const left=a.get(key),right=b.get(key);
    return {key,left,right,change:!left||!right?"Comparaison incomplète":
      left.condition!==right.condition || left.notes!==right.notes?"Différence à vérifier":"Mentions identiques"};
  });
}
