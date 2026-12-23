import type { Prisma } from "@/generated/prisma/client";
import { monthsPerPeriod } from "./lease-periodicity";
import { getParisDateParts, toParisDayKey as day } from "./paris-date";
import { computeProratedPeriodRent, computeRevisionProrata, rentHistory, rentAmendmentsSelect, validatedRevisionsSelect } from "./rent-period";
import { toCents } from "./money-cents";

import { provisionsForRange, provisionAmountForDays } from "./lease-state-at";
import { findBlockingRentCall, RENT_CALL_GUARD_SELECT, rentCallDuplicateMessage, rentCallGuardWhere } from "./rent-call-guard";

export const provisionCheckSelect = {
  where:{isActive:true},select:{lotId:true,label:true,startDate:true,endDate:true,monthlyAmount:true}
};

export class RentIssueError extends Error {}

type Lease = Parameters<typeof computeProratedPeriodRent>[0]["lease"] & {
  paymentFrequency: string;
  tenantHistories?: {startDate:Date;endDate:Date|null}[];
  chargeProvisions?: {lotId:string; label:string;startDate: Date; endDate: Date | null; monthlyAmount: number}[];
};
type Line = {label:string;totalHT:number};
type Supplement = {tenantId:string;societyId:string;periodStart:Date|null;periodEnd:Date|null;lines:Line[]};

// Uniquement les lignes explicitement rattachées à un appel émis.
// Ne jamais imputer un solde bancaire ni l’intégralité d’un complément multi-périodes.
export function linkedLines(call: Supplement & {invoiceNumber:string|null}, supplements: Supplement[]) {
  const number=call.invoiceNumber;
  if (!number || !call.periodStart || !call.periodEnd) return call.lines;
  const extra=supplements.filter(s=>s.societyId===call.societyId && s.tenantId===call.tenantId
    && s.periodStart && s.periodEnd && day(s.periodStart)<=day(call.periodStart!) && day(s.periodEnd)>=day(call.periodEnd!))
    .flatMap(s=>s.lines.filter(l=>l.label.endsWith(" — "+number) || l.label.endsWith(" — complément "+number)));
  return [...call.lines,...extra];
}

type Call = {periodStart: Date; periodEnd: Date; lines: {label: string;totalHT: number}[]};

export function expiredProvision(lease: Pick<Lease,"chargeProvisions">, start: Date) {
  const active = lease.chargeProvisions?.filter(p => p.monthlyAmount > 0) ?? [];
  const parts = getParisDateParts(start);
  const previous = new Date(Date.UTC(parts.year,parts.month-1,parts.day-1));
  return active.some(p => p.endDate && day(p.endDate) === day(previous)
    && !active.some(q => q.lotId===p.lotId && q.label===p.label && day(q.startDate) <= day(start)
      && (!q.endDate || day(q.endDate) >= day(start))));
}

export function rentIssue(lease: Lease, call: Call) {
  const {periodStart:start,periodEnd:end,lines} = call;
  const {year,month,day:date} = getParisDateParts(start);
  if (date !== 1 || day(end) !== day(new Date(Date.UTC(year,month-1+monthsPerPeriod(lease.paymentFrequency),0)))) return null;
  const rents = lines.filter(l => /^loyer\b/i.test(l.label.trim()));
  if (lease.tenantHistories?.some(h => day(h.startDate)>day(start) && day(h.startDate)<=day(end))) return null;
  const period = computeProratedPeriodRent({lease,periodStart:start,periodEnd:end});
  if (period.paidDays !== period.occupancy.totalDays) return null;
  const history = rentHistory(lease.rentRevisions,lease.amendments);
  if (history.filter(r=>day(r.effectiveDate)>day(start)&&day(r.effectiveDate)<=day(end)).length>1)
    return "Plusieurs changements de loyer sur cette période. Vérifiez le prorata avant émission.";
  const split = computeRevisionProrata(history,start,end,0,"","");
  const expected = split?.rentHT ?? period.rentHT;
  const billed = rents.reduce((s,l)=>s+toCents(l.totalHT),0);
  if (history.length && billed !== toCents(expected)) {
    return `Loyer de ${day(start).slice(0,7)} à contrôler. ${(billed/100).toFixed(2)} € HT facturés pour ${expected.toFixed(2)} € HT attendus. Vérifiez le bail, les avenants, les avoirs et les compléments avant correction.`;
  }
  const amounts = new Map<string,number>();
  for (const {provision:p,days} of provisionsForRange(lease.chargeProvisions,start,end)) {
    const key=p.label.trim().toLowerCase();
    const amount=provisionAmountForDays(p.monthlyAmount,monthsPerPeriod(lease.paymentFrequency),days,period.occupancy.totalDays);
    amounts.set(key,(amounts.get(key)??0)+toCents(amount));
  }
  for(const [key,value] of amounts){
    const charged=lines.filter(l=>{
      const label=l.label.trim().toLowerCase();
      return label===key || label.startsWith(key+" — ") || label.startsWith(key+" - ");
    }).reduce((s,l)=>s+toCents(l.totalHT),0);
    if(charged!==value) return `Vérifiez la ligne « ${key} » de ${day(start).slice(0,7)}. ${(value/100).toFixed(2)} € HT attendus, ${(charged/100).toFixed(2)} € HT saisis. Vérifiez les compléments déjà émis.`;
  }
  return null;
}

export async function invoiceRentRefusal(tx: Prisma.TransactionClient, societyId: string, id: string, lock = false) {
  if (lock) {
    await tx.$queryRaw`SELECT l.id FROM "Lease" l JOIN "Invoice" i ON i."leaseId"=l.id AND i."societyId"=l."societyId"
      WHERE i.id=${id} AND i."societyId"=${societyId} FOR UPDATE OF l, i`;
  }
  const row = await tx.invoice.findFirst({
    where:{id,societyId,invoiceType:"APPEL_LOYER"},
    select:{societyId:true,invoiceNumber:true,periodStart:true,periodEnd:true,leaseId:true,tenantId:true,lines:{select:{label:true,totalHT:true}},
      lease:{select:{id:true,societyId:true,tenantId:true,startDate:true,endDate:true,entryDate:true,exitDate:true,status:true,
        currentRentHT:true,paymentFrequency:true,progressiveRent:true,rentFreeMonths:true,
        chargeProvisions:provisionCheckSelect,
        tenantHistories:{select:{startDate:true,endDate:true}},
        rentSteps:{select:{startDate:true,endDate:true,rentHT:true}},
        amendments:rentAmendmentsSelect,rentRevisions:validatedRevisionsSelect}}}
  });
  if (!row?.leaseId || !row.periodStart || !row.periodEnd) return null;
  if (!row.lease || row.lease.societyId !== societyId) return "Bail à vérifier avant émission.";
  if (lock) {
    const candidates=await tx.invoice.findMany({
      where:rentCallGuardWhere(societyId,row.leaseId,{from:row.periodStart,to:row.periodEnd},{emittedOnly:true}),
      select:RENT_CALL_GUARD_SELECT,
    });
    const duplicate=findBlockingRentCall(candidates,{leaseId:row.leaseId,periodStart:row.periodStart,periodEnd:row.periodEnd,excludeId:id},"exact");
    if (duplicate) return rentCallDuplicateMessage(duplicate);
  }
  // Les parts des cotitulaires sont calculées séparément.
  if (row.lease.tenantId !== row.tenantId) return null;
  const call={periodStart:row.periodStart,periodEnd:row.periodEnd,lines:row.lines};
  const refusal=rentIssue(row.lease,call);
  if (!refusal || lock || !row.invoiceNumber) return refusal;
  const supplements=await tx.invoice.findMany({
    where:{societyId,tenantId:row.tenantId,leaseId:row.leaseId,invoiceType:"REFACTURATION",
      status:{notIn:["ANNULEE","BROUILLON"]},periodStart:{lte:row.periodStart},periodEnd:{gte:row.periodEnd}},
    select:{tenantId:true,societyId:true,periodStart:true,periodEnd:true,lines:{select:{label:true,totalHT:true}}}
  });
  return rentIssue(row.lease,{...call,lines:linkedLines(row,supplements)});
}
