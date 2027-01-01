// @vitest-environment node
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createPgliteDatabase, type PgliteDatabase } from "./pglite-database";
import { importBankStatement, previewBankStatement } from "@/actions/bank";
import { confirmChargeBank, searchChargeBank } from "@/actions/charge-bank";
import { buildBankAccountFallback, buildSupplierAccountFallback } from "@/actions/bank-reconciliation-shared";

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
const row={transactionDate:"2026-02-02",label:"EAU",amount:-91};
it("perte de réponse et rejeu sans référence",async()=>{
 const {id}=await account();
 expect((await importBankStatement("s",id,[row])).data?.imported).toBe(1);
 const replay=await importBankStatement("s",id,[row,{...row,amount:-8}]);
 const balance=(await pg.prisma.bankAccount.findUniqueOrThrow({where:{id}})).currentBalance;
 expect([replay.success,balance]).toEqual([false,-91]);
});
it("deux lignes homonymes sans référence suspendent le fichier avant toute insertion",async()=>{
 const {id}=await account();
 expect((await importBankStatement("s",id,[row,row])).success).toBe(false);
 expect(await pg.prisma.bankTransaction.count({where:{bankAccountId:id}})).toBe(0);
});
it("A1 et A2 distinctes, A1 identique rejouée, A1 modifiée suspendue même hors fenêtre",async()=>{
 const {id}=await account();
 const a={...row,reference:"A1"};
 expect((await importBankStatement("s",id,[a,{...a,reference:"A2"}])).data?.imported).toBe(2);
 expect((await importBankStatement("s",id,[a])).data?.duplicates).toBe(1);
 for(const other of [{amount:-120},{transactionDate:"2026-05-01"},{label:"AUTRE"}])
   expect((await importBankStatement("s",id,[{...a,...other}])).success).toBe(false);
 expect((await pg.prisma.bankAccount.findUniqueOrThrow({where:{id}})).currentBalance).toBe(-182);
});
it("collision dans le fichier, aucune première tranche écrite",async()=>{
 const {id}=await account();
 const rows=Array.from({length:201},(_,i)=>({...row,reference:"X"+i}));
 expect((await importBankStatement("s",id,[...rows,{...rows[0],amount:-120}])).success).toBe(false);
 expect(await pg.prisma.bankTransaction.count({where:{bankAccountId:id}})).toBe(0);
});
let seq=0;
async function setup(wrong:string) {
 const db=pg.prisma, bank=await account(), amount=100+(++seq);
 const doc=await db.document.create({data:{societyId:"s",fileName:"test.pdf",fileUrl:"/test",userTags:[],buildingId:"b",category:"facture"}});
 const charge=await db.charge.create({data:{societyId:"s",buildingId:"b",categoryId:"cat",description:"Eau",supplierName:"Eau",date,periodStart:date,periodEnd:date,amount,invoiceUrl:"/documents?documentId="+doc.id}});
 const tx=await db.bankTransaction.create({data:{bankAccountId:bank.id,transactionDate:date,amount:-amount,label:"Eau",reference:"F"+seq}});
 const accounts=[buildSupplierAccountFallback(wrong==="tiers"?{id:"x",supplierName:"Autre"}:charge),buildBankAccountFallback(wrong==="banque"?{...bank,id:"other"}:bank)];
 const lines=await Promise.all(accounts.map(async(a,i)=>{
  const acc=await db.accountingAccount.create({data:{...a,societyId:"s"}});
  return {accountId:acc.id,debit:i?0:amount,credit:i?amount:0};
 }));
 const entry=await db.journalEntry.create({data:{societyId:"s",journalType:"BQUE",entryDate:date,fiscalYearId:"year",label:"Eau",reference:tx.reference,documentId:doc.id,lines:{create:lines}}});
 const find=async()=> (await searchChargeBank("s",charge.id)).candidates.find(t=>t.id===tx.id);
 const candidate=await find();
 const confirm=()=>confirmChargeBank("s",{id:charge.id,transactionId:tx.id,token:candidate?.token??"x".repeat(64),confirmed:true});
 return {charge,tx,entry,doc,find,candidate,confirm};
}
it.each(["tiers","banque"])("refuse un brouillon non concordant · %s",async wrong=>{
 const x=await setup(wrong);
 const result=await x.confirm();
 const c=await pg.prisma.charge.findUniqueOrThrow({where:{id:x.charge.id}});
 expect([!!x.candidate?.token,!!result.error,c.isPaid,c.bankTransactionId]).toEqual([false,true,false,null]);
});
it("réutilise le brouillon concordant une seule fois",async()=>{
 const x=await setup("");
 expect(x.candidate?.token).toBeTruthy();
 expect((await x.confirm()).error).toBeNull();
 expect((await x.confirm()).error).toBeTruthy();
 expect((await pg.prisma.bankTransaction.findUniqueOrThrow({where:{id:x.tx.id}})).journalEntryId).toBe(x.entry.id);
});
it("pièce retirée entre recherche et confirmation",async()=>{
 const x=await setup("");
 expect(x.candidate?.token).toBeTruthy();
 await pg.prisma.document.update({where:{id:x.doc.id},data:{deletedAt:date}});
 expect((await x.confirm()).error).toBeTruthy();
});
it.each(["montant","statut","débit","droits"])("refuse après changement de %s",async cause=>{
 const x=await setup("");
 expect(x.candidate?.token).toBeTruthy();
 const db=pg.prisma;
 if(cause==="montant") await db.charge.update({where:{id:x.charge.id},data:{amount:x.charge.amount+0.01}});
 if(cause==="statut") await db.journalEntry.update({where:{id:x.entry.id},data:{isValidated:true}});
 if(cause==="débit") await db.bankTransaction.update({where:{id:x.tx.id},data:{isReconciled:true}});
 if(cause==="droits") await db.userSociety.update({where:{id:"access"},data:{modulePermissions:{
   banque:["read"],charges:["read","write"],comptabilite:["read","write"]
 }}});
 expect((await x.find())?.token).toBeFalsy();
 expect((await x.confirm()).error).toBeTruthy();
 const c=await db.charge.findUniqueOrThrow({where:{id:x.charge.id}});
 expect([c.isPaid,c.bankTransactionId]).toEqual([false,null]);
 expect(await db.auditLog.count({where:{entityId:c.id}})).toBe(0);
 if(cause==="droits") await db.userSociety.update({where:{id:"access"},data:{modulePermissions:{banque:["read","write"],charges:["read","write"],comptabilite:["read","write"]}}});
});

it.each([[0,2],[1,2],[1,1]])("aperçu avec %i débit en base et %i dans le fichier, reprise plafonnée à deux",async(present,size)=>{
 const {id}=await account();
 const db=pg.prisma;
 await db.bankAccount.update({where:{id},data:{initialBalance:1000,currentBalance:1000}});
 if(present) expect((await importBankStatement("s",id,[row])).success).toBe(true);
 const rows=Array.from({length:size},(_,i)=>({...row,line:i+2}));
 const preview=await previewBankStatement("s",id,rows);
 expect(preview.pairs).toEqual([{lines:size===1?[2]:[2,3],label:"EAU",cents:-9100,date:row.transactionDate,present,add:2-present}]);
 expect(preview.token).toBeTruthy();
 const consent={token:preview.token!,confirmed:true} as const;
 expect((await importBankStatement("s",id,rows)).success).toBe(false);
 expect((await importBankStatement("s",id,rows,{...consent,token:"incorrect"})).success).toBe(false);
 expect(await db.bankTransaction.count({where:{bankAccountId:id}})).toBe(present);
 expect((await importBankStatement("s",id,rows,consent)).data).toMatchObject({imported:2-present,duplicates:size+present-2});
 expect((await importBankStatement("s",id,rows,consent)).success).toBe(false);
 expect((await previewBankStatement("s",id,[row,row])).error).toMatch(/déjà présents/);
 const saved=await db.bankTransaction.findMany({where:{bankAccountId:id}});
 expect(saved.map(t=>[t.amount,t.reference,t.externalId])).toEqual([[-91,null,null],[-91,null,null]]);
 expect((await db.bankAccount.findUniqueOrThrow({where:{id}})).currentBalance).toBe(818);
 expect(await db.auditLog.count({where:{entityId:{in:saved.map(t=>t.importBatch!)}}})).toBe(1);
});
it("une confirmation périmée ou destinée à un autre compte ne valide aucune ligne",async()=>{
 const {id}=await account(), other=await account();
 const pair=[row,row];
 const consent={token:(await previewBankStatement("s",id,pair)).token!,confirmed:true} as const;
 expect((await importBankStatement("s",other.id,pair,consent)).success).toBe(false);
 expect((await importBankStatement("s",id,[...pair,{...row,amount:-8}],consent)).success).toBe(false);
 await importBankStatement("s",id,[row]);
 expect((await importBankStatement("s",id,pair,consent)).success).toBe(false);
 expect(await pg.prisma.bankTransaction.count({where:{bankAccountId:{in:[id,other.id]}}})).toBe(1);
});
it("les autres ambiguïtés sont bloquées dès l’aperçu",async()=>{
 const {id}=await account();
 for(const rows of [[row,row,row],[row,{...row,transactionDate:"2026-02-03"}],[row,{...row,label:"EAU 123"}],
   [row,{...row,reference:"X"}],[{...row,amount:91},{...row,amount:91}],[{...row,reference:"A"},{...row,reference:"A",amount:-92}]]){
   const review=await previewBankStatement("s",id,rows);
   expect(review.error).toBeTruthy();
   expect(review.token).toBeUndefined();
   expect((await importBankStatement("s",id,rows)).success).toBe(false);
 }
 expect(await pg.prisma.bankTransaction.count({where:{bankAccountId:id}})).toBe(0);
});
it("une ambiguïté non résolue suspend aussi les paires confirmables",async()=>{
 const {id}=await account();
 const credit={...row,amount:31};
 const rows=[row,row,credit,credit];
 const review=await previewBankStatement("s",id,rows);
 expect(review.possibleLines).toEqual([1,2,3,4]);
 expect(review.error).toBeTruthy();
 expect(review.token).toBeUndefined();
 expect((await importBankStatement("s",id,rows)).success).toBe(false);
 expect(await pg.prisma.bankTransaction.count({where:{bankAccountId:id}})).toBe(0);
});
it("un tiers ne peut pas consulter l’aperçu d’un autre compte",async()=>{
 const {id}=await account();
 await expect(previewBankStatement("autre",id,[row,row])).rejects.toThrow();
});
