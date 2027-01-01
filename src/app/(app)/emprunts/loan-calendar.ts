import { loanAgenda } from "@/lib/loan-agenda";
import { toParisDayKey } from "@/lib/paris-date";

export type Instalment = NonNullable<ReturnType<typeof loanAgenda>["next"]>;

export function monthKey(today: string, offset: number) {
  const d = new Date(today.slice(0,7) + "-01T00:00:00Z");
  d.setUTCMonth(d.getUTCMonth()+offset);
  return d.toISOString().slice(0,7);
}

export function remainingDates(lines: Parameters<typeof loanAgenda>[0], now: Date) {
  const today=toParisDayKey(now);
  const end=monthKey(today,12)+"-01";
  const byDay=new Map<string,typeof lines>();
  for (const line of lines) {
    if (line.isPaid || !Number.isFinite(line.dueDate.getTime())) continue;
    const day=toParisDayKey(line.dueDate);
    if (day<today || day>=end) continue;
    const bucket=byDay.get(day) ?? [];
    bucket.push(line);
    byDay.set(day,bucket);
  }
  return [...byDay.values()].flatMap(bucket=>{
    const {next,invalid}=loanAgenda(bucket,now);
    return next && !invalid ? [next] : [];
  }).sort((a,b)=>a.day.localeCompare(b.day));
}

type Contract = {id:string; label:string; lender:string; dates?:Instalment[]};
export function calendar(rows:Contract[], today:string, months:number) {
  const end=monthKey(today,months)+"-01";
  const dates=rows.flatMap(l=>(l.dates ?? []).filter(d=>d.day>=today && d.day<end)
    .map(d=>({...d,id:l.id,label:l.label,lender:l.lender}))).sort((a,b)=>a.day.localeCompare(b.day));
  const monthly=new Map<string,number>(), lenders=new Map<string,number>();
  let principal=0,interest=0,insurance=0;
  for (const d of dates) {
    const m=d.day.slice(0,7);
    monthly.set(m,(monthly.get(m) ?? 0)+d.cents);
    lenders.set(d.lender,(lenders.get(d.lender) ?? 0)+d.cents);
    principal+=d.principal;
    interest+=d.interest;
    insurance+=d.insurance;
  }
  const peak=[...monthly].sort((a,b)=>b[1]-a[1])[0];
  return {dates,monthly:[...monthly],peak,lenders:[...lenders].sort((a,b)=>b[1]-a[1]),
    principal,interest,insurance,total:principal+interest+insurance};
}
