// @vitest-environment node
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createPgliteDatabase, type PgliteDatabase } from "./pglite-database";
const state = vi.hoisted(()=>({prisma:null as unknown}));
vi.mock("@/lib/prisma",()=>({get prisma(){return state.prisma}}));
vi.mock("@/lib/auth",()=>({auth:async()=>({user:{id:"agent"}})}));
vi.mock("@/lib/audit",()=>({createAuditLog:vi.fn()}));
vi.mock("next/cache",()=>({revalidatePath:vi.fn(),revalidateTag:vi.fn()}));
vi.mock("@/lib/revalidate-analytics",()=>({revalidateSocietyAnalytics:vi.fn()}));
let pg:PgliteDatabase;
const date=new Date("2026-02-02T12:00:00Z");
beforeAll(async()=>{
  pg=await createPgliteDatabase();
  const db=pg.prisma;
  state.prisma=db;
  await pg.db.exec("SET session_replication_role = origin");
  await db.user.create({data:{id:"agent",email:"agent@example.invalid",passwordHash:"fixture"}});
  await db.society.create({data:{id:"s",name:"SCI",legalForm:"SCI",addressLine1:"A",postalCode:"75001",city:"Paris",taxRegime:"IS",vatRegime:"TVA"}});
  await db.userSociety.create({data:{id:"access",userId:"agent",societyId:"s",role:"ADMIN_SOCIETE"}});
  await db.building.create({data:{id:"b",societyId:"s",name:"B",addressLine1:"A",postalCode:"75001",city:"Paris",buildingType:"BUREAU"}});
  await db.chargeCategory.create({data:{id:"cat",societyId:"s",buildingId:"b",name:"Eau",nature:"RECUPERABLE"}});
  await db.fiscalYear.create({data:{id:"year",societyId:"s",year:2026,startDate:new Date("2026-01-01"),endDate:new Date("2026-12-31")}});
},120000);
afterAll(async()=>{await pg?.close()});
const account=()=>pg.prisma.bankAccount.create({data:{societyId:"s",bankName:"Banque",accountName:"Courant",ibanEncrypted:"fixture",qontoAccountId:crypto.randomUUID(),currentBalance:0}});
import {
  generateJournalEntry, reconcileWithBalanceAdjustment, reconcileWithInvoice, reconcileWithLoanLine,
} from "@/actions/bank-reconciliation-mutations";
import { buildBankAccountFallback } from "@/actions/bank-reconciliation-shared";
vi.mock("@/lib/webhooks/business-events",()=>({becamePaid:()=>false,emitPaymentOutcome:vi.fn()}));
vi.mock("@/lib/after-response",()=>({runAfterResponse:vi.fn()}));

async function movement(amount:number) {
  const bank=await account();
  const tx=await pg.prisma.bankTransaction.create({data:{
    bankAccountId:bank.id,transactionDate:date,amount,label:"TEST",reference:crypto.randomUUID(),
  }});
  return {tx,bank};
}
async function schedule() {
  const loan=await pg.prisma.loan.create({data:{
    societyId:"s",label:"Prêt",lender:"Test",amount:900,interestRate:2,durationMonths:12,
    startDate:date,endDate:new Date("2027-02-02"),
  }});
  return pg.prisma.loanAmortizationLine.create({data:{
    loanId:loan.id,period:1,dueDate:date,principalPayment:900,interestPayment:80,
    insurancePayment:20,totalPayment:1000,remainingBalance:0,
  }});
}
async function entries(reference:string|null) {
  return pg.prisma.journalEntry.findMany({where:{societyId:"s",reference},
    include:{lines:{include:{account:true}}}});
}
async function residual(amount=400) {
  const tenant=await pg.prisma.tenant.create({data:{societyId:"s",entityType:"PERSONNE_PHYSIQUE",lastName:"Test",email:crypto.randomUUID()+"@example.invalid"}});
  const adj=await pg.prisma.tenantBalanceAdjustment.create({data:{
    societyId:"s",tenantId:tenant.id,label:"Solde",amount,dueDate:date,
  }});
  const invoice=await pg.prisma.invoice.create({data:{
    societyId:"s",tenantId:tenant.id,invoiceType:"REFACTURATION",status:"ENVOYEE",
    issueDate:date,dueDate:date,totalHT:600,totalTTC:600,totalVAT:0,
  }});
  return {adj,invoice};
}
it("prêt : suspend une écriture générique sans pointer le capital",async()=>{
  const {tx}=await movement(-1000), line=await schedule();
  expect(await generateJournalEntry("s",tx.id)).toMatchObject({success:true});
  const before=await entries(tx.reference);
  const result=await reconcileWithLoanLine("s",tx.id,line.id);
  expect(result.success).toBe(false);
  expect(result.error).toMatch(/écriture/i);
  expect(await entries(tx.reference)).toEqual(before);
  expect(await pg.prisma.loanAmortizationLine.findUniqueOrThrow({where:{id:line.id}}))
    .toMatchObject({isPaid:false,principalBankTransactionId:null});
  expect(await pg.prisma.bankTransaction.findUniqueOrThrow({where:{id:tx.id}}))
    .toMatchObject({isReconciled:false,journalEntryId:before[0].id});
});
it.each([true,false])("1 000 = 600 facture + 400 reprise, génération intermédiaire %s",async generated=>{
  const {tx}=await movement(1000), {adj,invoice}=await residual();
  expect(await reconcileWithInvoice("s",tx.id,invoice.id)).toMatchObject({success:true});
  expect(await entries(tx.reference)).toHaveLength(0);
  if(generated)expect(await generateJournalEntry("s",tx.id)).toMatchObject({success:true});
  const before=await entries(tx.reference);
  expect(await reconcileWithBalanceAdjustment("s",tx.id,adj.id)).toMatchObject({success:true});
  expect((await reconcileWithBalanceAdjustment("s",tx.id,adj.id)).success).toBe(false);
  const all=await entries(tx.reference);
  expect(all).toHaveLength(1);
  if(generated)expect(all[0].id).toBe(before[0].id);
  expect(all[0].lines.filter(l=>l.account.code.startsWith("512")).map(l=>l.debit)).toEqual([1000]);
  expect(await pg.prisma.bankTransaction.findUniqueOrThrow({where:{id:tx.id}}))
    .toMatchObject({isReconciled:true,journalEntryId:all[0].id});
});
// Un seul client PGlite. La lecture globale des catégories ne doit pas
// demander une deuxième connexion pendant la transaction du générateur.
vi.mock("@/lib/accounting-category-mapping",async importOriginal=>({
  ...await importOriginal<typeof import("@/lib/accounting-category-mapping")>(),
  loadMappingsForSociety:async()=>[],
}));
async function draft(bank:Awaited<ReturnType<typeof account>>,tx:Awaited<ReturnType<typeof movement>>["tx"],lines:[string,number][]) {
  const db=pg.prisma;
  const definitions=await Promise.all(lines.map(async ([code,value])=>{
    const a=await db.accountingAccount.upsert({
      where:{societyId_code:{societyId:"s",code}},update:{},
      create:{societyId:"s",code,label:code,type:code[0]},
    });
    return {accountId:a.id,debit:Math.max(value,0),credit:Math.max(-value,0)};
  }));
  const entry=await db.journalEntry.create({data:{
    societyId:"s",journalType:"BQUE",entryDate:date,reference:tx.reference,
    label:bank.accountName ?? "Test",fiscalYearId:"year",lines:{create:definitions},
  }});
  await db.bankTransaction.update({where:{id:tx.id},data:{journalEntryId:entry.id}});
  return entry;
}
it.each(["nouveau","correct","ventilation","banque","validé","date","référence","lettré"])("prêt : %s",async mode=>{
  const {tx,bank}=await movement(-1000),line=await schedule(),db=pg.prisma;
  const code=buildBankAccountFallback(bank).code;
  if(mode!=="nouveau"){
    const e=await draft(bank,tx,[[mode==="banque"?"5129999999":code,-1000],
      ["164000",900],["661100",mode==="ventilation"?79:80],["616000",mode==="ventilation"?21:20]]);
    if(mode==="validé")await db.journalEntry.update({where:{id:e.id},data:{isValidated:true}});
    if(mode==="date")await db.journalEntry.update({where:{id:e.id},data:{entryDate:new Date("2026-03-01")}});
    if(mode==="référence")await db.journalEntry.update({where:{id:e.id},data:{reference:"Autre"}});
    if(mode==="lettré")await db.journalEntryLine.updateMany({where:{journalEntryId:e.id},data:{letteringCode:"A"}});
  }
  const ok=mode==="nouveau"||mode==="correct";
  const before=await entries(tx.reference);
  const result=await reconcileWithLoanLine("s",tx.id,line.id);
  expect(result.success,result.error).toBe(ok);
  expect((await db.loanAmortizationLine.findUniqueOrThrow({where:{id:line.id}})).isPaid).toBe(ok);
  const all=await entries(tx.reference);
  if(mode!=="nouveau")expect(all).toEqual(before);
  if(ok){
    expect(all).toHaveLength(1);
    expect(all[0].lines.map(l=>[l.account.code,l.debit-l.credit]).sort()).toEqual(
      [["164000",900],["616000",20],["661100",80],[code,-1000]].sort());
    expect((await reconcileWithLoanLine("s",tx.id,line.id)).success).toBe(false);
  }
});
it("reprise : bloque un brouillon non concordant sans le remplacer",async()=>{
  const {tx,bank}=await movement(1000),{adj}=await residual(1000);
  const entry=await draft(bank,tx,[[buildBankAccountFallback(bank).code,1000],["658",-1000]]);
  expect((await reconcileWithBalanceAdjustment("s",tx.id,adj.id)).success).toBe(false);
  expect(await entries(tx.reference)).toHaveLength(1);
  expect(await pg.prisma.bankTransaction.findUniqueOrThrow({where:{id:tx.id}}))
    .toMatchObject({isReconciled:false,journalEntryId:entry.id});
  expect((await pg.prisma.tenantBalanceAdjustment.findUniqueOrThrow({where:{id:adj.id}})).isReconciled).toBe(false);
});

import { markAmortizationLinePaid } from "@/actions/loan-mutations";
it("pointage manuel : conserve les parts bancaires et refuse de rouvrir une échéance soldée",async()=>{
  const db=pg.prisma,line=await schedule();
  const read=()=>db.loanAmortizationLine.findUniqueOrThrow({where:{id:line.id}});
  for(const amount of [80,20,900]){
    const {tx}=await movement(-amount);
    expect(await reconcileWithLoanLine("s",tx.id,line.id)).toMatchObject({success:true});
    if(amount===80){
      expect(await markAmortizationLinePaid("s",line.id,true)).toMatchObject({success:true});
      expect(await markAmortizationLinePaid("s",line.id,false)).toMatchObject({success:true});
      expect(await read()).toMatchObject({isPaid:false,interestBankTransactionId:tx.id,
        interestPaidAt:date,principalPaidAt:null,insurancePaidAt:null});
    }
  }
  const paid=await read();
  expect(paid.isPaid).toBe(true);
  expect((await markAmortizationLinePaid("s",line.id,false)).error).toMatch(/banque/);
  expect(await read()).toEqual(paid);
});
it.each([true,false])("400 reprise puis 600 facture, brouillon incompatible %s",async incompatible=>{
  const {tx,bank}=await movement(1000), {adj,invoice}=await residual();
  const db=pg.prisma;
  expect(await reconcileWithBalanceAdjustment("s",tx.id,adj.id)).toMatchObject({success:true});
  expect(await entries(tx.reference)).toHaveLength(0);
  if(incompatible)await draft(bank,tx,[[buildBankAccountFallback(bank).code,1000],["658",-1000]]);
  const result=await reconcileWithInvoice("s",tx.id,invoice.id);
  expect(result.success).toBe(!incompatible);
  expect(await entries(tx.reference)).toHaveLength(1);
  expect(await db.payment.count({where:{invoiceId:invoice.id}})).toBe(incompatible?0:1);
  expect((await db.bankTransaction.findUniqueOrThrow({where:{id:tx.id}})).isReconciled).toBe(!incompatible);
  expect((await db.tenantBalanceAdjustment.findUniqueOrThrow({where:{id:adj.id}})).isReconciled).toBe(true);
});
