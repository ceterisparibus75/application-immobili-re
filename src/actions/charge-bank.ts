"use server";

import { createHash } from "node:crypto";
import { z } from "zod";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireSocietyActionContext } from "@/lib/action-society";
import { scoreDebit } from "@/lib/charge-control";
import { toCents } from "@/lib/money-cents";
import { startOfAccountingDay, startOfNextAccountingDay } from "@/lib/accounting-dates";
import { lockDraftJournalEntries, requireOpenFiscalYearIdForDate } from "@/lib/accounting-period";
import { balancedLines } from "@/lib/journal-balance";
import { supplierEntry } from "@/lib/supplier-split";
import { buildBankAccountFallback, buildSupplierAccountFallback, upsertAccountingAccount } from "./bank-reconciliation-shared";
import type { Prisma } from "@/generated/prisma/client";
import { revalidateSocietyAnalytics } from "@/lib/revalidate-analytics";

const fields = {
  id:true, societyId:true, date:true, description:true, supplierName:true, amount:true, updatedAt:true, isPaid:true,
  bankTransactionId:true, statementId:true, buildingId:true, invoiceUrl:true, building:{select:{name:true}},
  supplierInvoice:{select:{id:true,societyId:true,invoiceNumber:true,updatedAt:true,amountTTC:true,
    status:true,paymentStatus:true,bankAccountId:true,bankJournalEntryId:true,paymentReference:true,
    currency:true,supplierSiret:true,supplierName:true}},
} as const;
const txFields = {
  id:true, bankAccountId:true, label:true, reference:true, amount:true, transactionDate:true,
  bankAccount:{select:{id:true,bankName:true,accountName:true}},
} as const;

async function group(db: Prisma.TransactionClient, societyId:string, id:string) {
  const first = await db.charge.findFirst({where:{id,societyId,building:{societyId}},select:fields});
  if (!first) return null;
  // Seules les lignes issues du même import PDF ont un préfixe déterministe.
  const rows = first.invoiceUrl?.startsWith("/documents?documentId=") && /^c[a-f0-9]{24}\d{3}$/.test(id)
    ? await db.charge.findMany({where:{societyId,building:{societyId},id:{startsWith:id.slice(0,-3)},invoiceUrl:first.invoiceUrl},
      select:fields,orderBy:{id:"asc"}}) : [first];
  if (!rows.some(c=>c.id===id) || rows.some(c=>c.supplierInvoice && c.supplierInvoice.societyId!==societyId)) return null;
  const amount=rows.reduce((s,c)=>s+toCents(c.amount),0)/100;
  const bill=first.supplierInvoice;
  const blocked = rows.some(c=>c.statementId || c.bankTransactionId || c.amount<=0 ||
    c.supplierName!==first.supplierName || (c.supplierInvoice && rows.length>1)) ||
    (bill && (bill.bankJournalEntryId || bill.currency!=="EUR" || !["VALIDATED","PAID"].includes(bill.status)
      || bill.paymentStatus==="PENDING" || toCents(bill.amountTTC ?? 0)!==toCents(amount)));
  return {first,rows,amount,bill,blocked};
}

type BankRow = Prisma.BankTransactionGetPayload<{select:typeof txFields}>;
function token(groupData: unknown, bank:BankRow, entry:unknown) {
  return createHash("sha256").update(JSON.stringify([groupData,bank,entry])).digest("hex");
}

function free(societyId:string) {
  return {bankAccount:{societyId},amount:{lt:0},journalEntryId:null,isReconciled:false,
    reconciliations:{none:{}},matchedCharges:{none:{}}};
}

async function entryChoice(db:Prisma.TransactionClient,societyId:string,bank:BankRow) {
  const day=bank.transactionDate;
  const matches=await db.journalEntry.findMany({
    where:{societyId,journalType:"BQUE",bankTransaction:null,
      entryDate:{gte:startOfAccountingDay(day),lt:startOfNextAccountingDay(day)},
      lines:{some:{credit:-bank.amount,account:{societyId,code:{startsWith:"512"}}}}},
    select:{id:true,label:true,updatedAt:true,status:true,isValidated:true,
      lines:{orderBy:{id:"asc"},select:{account:{select:{code:true,label:true,societyId:true}},debit:true,credit:true}}},
    take:2,
  });
  if (!matches.length) return {id:null, label:"Nouvelle écriture de banque en brouillon", blocked:false};
  const e=matches[0];
  const info=supplierEntry(e.lines);
  if (matches.length!==1 || e.status!=="BROUILLON" || e.isValidated || !info || info.cents!==-toCents(bank.amount)
    || e.lines.some(l=>l.account.societyId!==societyId) || await db.supplierInvoice.count({where:{societyId,bankJournalEntryId:e.id}}))
    return {id:null,label:"Écriture existante à vérifier dans le journal de banque",blocked:true};
  return {id:e.id,version:e.updatedAt,label:"Réutiliser "+e.label+" · "+info.bank+" → "+info.supplier,blocked:false};
}

export async function searchChargeBank(societyId:string,id:string) {
  await requireSocietyActionContext(societyId,{ minRole: "COMPTABLE", module: "charges", permission: "read" });
  const g=await group(prisma,societyId,id);
  if (!g) throw Error("Charge introuvable");
  const {first,rows,amount,bill}=g;
  const linkedId=first.bankTransactionId;
  const linked=linkedId || bill?.bankJournalEntryId ? await prisma.bankTransaction.findFirst({
    where:{bankAccount:{societyId},isReconciled:true,...(linkedId?{id:linkedId}:{journalEntryId:bill!.bankJournalEntryId!})},
    select:txFields}) : null;
  const summary={amount, linked, items:rows.map(c=>({id:c.id,label:c.description,building:c.building.name,amount:c.amount}))};
  const date=first.date.getTime();
  const day=86400000;
  if (linked || amount<=0) return {...summary,candidates:[],truncated:false};
  const [exact,near,prior,oldBills]=await Promise.all([
    prisma.bankTransaction.findMany({where:{...free(societyId),amount:-amount,transactionDate:{gte:new Date(date-120*day),lt:new Date(date+366*day)}},
      select:txFields,orderBy:{transactionDate:"asc"},take:101}),
    prisma.bankTransaction.findMany({where:{...free(societyId),transactionDate:{gte:new Date(date-15*day),lt:new Date(date+91*day)},
      amount:{lt:0,not:-amount, gte:-amount*4}},select:txFields,orderBy:{transactionDate:"asc"},take:201}),
    first.supplierName ? prisma.charge.findMany({where:{societyId,supplierName:first.supplierName,buildingId:first.buildingId,
      bankTransaction:{bankAccount:{societyId},isReconciled:true}},select:{bankTransaction:{select:{label:true}}},orderBy:{date:"desc"},take:20}) : [],
    first.supplierName ? prisma.supplierInvoice.findMany({where:{societyId,supplierName:first.supplierName,status:"PAID",
      charge:{societyId,buildingId:first.buildingId},bankJournalEntryId:{not:null}},select:{bankJournalEntryId:true},
      orderBy:{paymentExecutedAt:"desc"},take:20}) : [],
  ]);
  const oldBank=oldBills.length ? await prisma.bankTransaction.findMany({where:{bankAccount:{societyId},isReconciled:true,
    journalEntryId:{in:oldBills.map(i=>i.bankJournalEntryId!)}},select:{label:true}}) : [];
  const history=[...prior.map(p=>p.bankTransaction?.label ?? ""),...oldBank.map(t=>t.label)];
  const ranked=[...exact,...near].map(t=>({t,...scoreDebit({...first,amount,reference:bill?.invoiceNumber ?? first.description.split(" · ")[0]},t,history)}))
    .filter(x=>x.exact || x.score>=12).sort((a,b)=>Number(b.exact)-Number(a.exact)||b.score-a.score||
      Math.abs(a.t.transactionDate.getTime()-date)-Math.abs(b.t.transactionDate.getTime()-date));
  const candidates=await Promise.all(ranked.slice(0,8).map(async ({t,exact,score,reasons})=>{
    const choice=exact && !g.blocked && (!bill?.bankAccountId || bill.bankAccountId===t.bankAccountId)
      ? await entryChoice(prisma,societyId,t) : {blocked:true,label:exact?"Affectation à vérifier en banque":-t.amount<amount?"Paiement partiel possible · reste indicatif":"Virement groupé possible"};
    return {...t,score,reasons,exact,plan:choice.label,token:choice.blocked?null:token(g,t,choice)};
  }));
  return {...summary,candidates,truncated:exact.length>100||near.length>200||ranked.length>8};
}

const inputSchema=z.object({id:z.string().min(1),transactionId:z.string().min(1),token:z.string().length(64),confirmed:z.literal(true)});
class Changed extends Error {}
export async function confirmChargeBank(societyId:string,input:z.input<typeof inputSchema>) {
  const {userId}=await requireSocietyActionContext(societyId,{ minRole: "COMPTABLE", module: "charges", permission: "write" });
  const parsed=inputSchema.safeParse(input);
  if (!parsed.success) return {error:"Confirmation requise."};
  const {id,transactionId}=parsed.data;
  try {
    await prisma.$transaction(async db=>{
      await db.$queryRaw`SELECT t.id FROM "BankTransaction" t JOIN "BankAccount" a ON a.id=t."bankAccountId"
        WHERE t.id=${transactionId} AND a."societyId"=${societyId} FOR UPDATE OF t`;
      const t=await db.bankTransaction.findFirst({where:{...free(societyId),id:transactionId},select:txFields});
      const g=await group(db,societyId,id);
      if (!t || !g || g.blocked || toCents(g.amount)!==-toCents(t.amount) ||
        (g.bill?.bankAccountId && g.bill.bankAccountId!==t.bankAccountId)) throw new Changed();
      const choice=await entryChoice(db,societyId,t);
      if (choice.blocked || token(g,t,choice)!==parsed.data.token) throw new Changed();
      const fiscalYearId=await requireOpenFiscalYearIdForDate(db,societyId,t.transactionDate);
      let journalEntryId=choice.id;
      if (journalEntryId) await lockDraftJournalEntries(db,societyId,[journalEntryId],"modifier");
      else {
        const supplier=await upsertAccountingAccount(db,societyId,buildSupplierAccountFallback(g.bill ?? g.first));
        const bank=await upsertAccountingAccount(db,societyId,buildBankAccountFallback(t.bankAccount));
        const entry=await db.journalEntry.create({data:{societyId,fiscalYearId,journalType:"BQUE",status:"BROUILLON",
          label:t.label,entryDate:t.transactionDate,reference:t.reference,lines:{create:balancedLines([
            {accountId:supplier.id,debit:g.amount,credit:0,label:g.first.description},
            {accountId:bank.id,debit:0,credit:g.amount,label:t.label},
          ])}}});
        journalEntryId=entry.id;
      }
      const claim=await db.bankTransaction.updateMany({where:{...free(societyId),id:transactionId},data:{isReconciled:true,journalEntryId}});
      if (claim.count!==1) throw new Changed();
      if (g.bill) {
        const bill=await db.supplierInvoice.updateMany({where:{societyId,id:g.bill.id,chargeId:id,updatedAt:g.bill.updatedAt,bankJournalEntryId:null},
          data:{status:"PAID",paymentStatus:"CONFIRMED",paymentExecutedAt:t.transactionDate,bankAccountId:t.bankAccountId,
            bankJournalEntryId:journalEntryId,paymentReference:g.bill.paymentReference || t.reference || t.label}});
        if (bill.count!==1) throw new Changed();
      }
      const changed=await db.charge.updateMany({where:{societyId,bankTransactionId:null,OR:g.rows.map(r=>({id:r.id,updatedAt:r.updatedAt}))},
        data:{bankTransactionId:t.id,isPaid:true}});
      if (changed.count!==g.rows.length) throw new Changed();
      const targets=[["BankTransaction",transactionId],...g.rows.map(r=>["Charge",r.id]),...(g.bill?[["SupplierInvoice",g.bill.id]]:[])];
      await db.auditLog.createMany({data:targets.map(([entity,entityId])=>({userId,societyId,action:"UPDATE" as const,entity,entityId,
        details:{action:"charge_bank_match",transactionId,journalEntryId,reused:!!choice.id,amount:g.amount,charges:g.rows.map(r=>r.id)}}))});
    },{isolationLevel:"Serializable",timeout:20000});
  } catch(e) {
    if (e instanceof Changed) return {error:"Débit indisponible ou données modifiées. Relancez la recherche."};
    console.error("[charge-bank]",e);
    return {error:"Rapprochement impossible. Vérifiez le journal et l’ouverture de l’exercice."};
  }
  for(const path of ["/charges","/banque","/comptabilite"]) revalidatePath(path,"layout");
  revalidateSocietyAnalytics(societyId);
  return {error:null};
}
