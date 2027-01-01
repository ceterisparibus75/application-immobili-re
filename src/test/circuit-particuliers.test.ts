// @vitest-environment node
import {beforeAll,afterAll,expect,it,vi} from "vitest";
import { createPgliteDatabase, type PgliteDatabase } from "./pglite-database";
import { emissionClearance, inspectClearance } from "@/lib/invoice-clearance";
import {reviewInvoice} from "@/actions/invoice-clearance";
const state=vi.hoisted(()=>({db:null as unknown}));
vi.mock("@/lib/prisma",()=>({get prisma(){return state.db;}}));
vi.mock("@/lib/action-society",()=>({UnauthenticatedActionError:class extends Error{},requireSocietyActionContext:async()=>{

  return {userId:"agent"};
}}));
vi.mock("next/cache",()=>({revalidatePath:vi.fn()}));
vi.mock("@/lib/audit",()=>({createAuditLog:vi.fn()}));
vi.mock("@/lib/env",()=>({env:{PA_API_BASE_URL:"https://simulation.invalid",PA_API_KEY:"fictif",NEXT_PUBLIC_SUPABASE_URL:"http://localhost",SUPABASE_SERVICE_ROLE_KEY:"test"}}));
let pg:PgliteDatabase;

beforeAll(async()=>{
  pg=await createPgliteDatabase();
  const db=state.db=pg.prisma;
  await db.society.create({data:{id:"s",ownerId:"agent",name:"Exemple",addressLine1:"Rue fictive",postalCode:"69001",city:"Lyon",legalForm:"SAS",taxRegime:"IS",vatRegime:"TVA"}});
  for (const id of ["part","absent"]) await db.tenant.create({data:{
    id,societyId:"s",email:id+"@example.invalid",entityType:id==="part"?"PERSONNE_PHYSIQUE":"PERSONNE_MORALE",
    ...(id==="part"?{firstName:"Test",lastName:"Fictif"}:{companyName:"Fictive",siren:id==="pro"?"123456789":null}),
  }});
},60000);
afterAll(async()=>pg?.close());
const pro={quality:"professional",operation:"business",clause:"standard",verified:true,evidence:"TEST-1"};
const version=async(id:string)=>(await inspectClearance("s",id))!.version;
import {submitInvoice} from "@/actions/einvoicing";
import {writeFileSync} from "node:fs";
const sink=vi.fn(async (url:string, init:RequestInit)=>Response.json({id:42,processing_rule:url.includes("B2C")?"B2C":"B2B"}));
beforeAll(()=>vi.stubGlobal("fetch",sink));
afterAll(()=>vi.unstubAllGlobals());
vi.mock("@/lib/pa-oauth",()=>({getSocietyAccessToken:async()=>null}));
vi.mock("@/lib/revalidate-analytics",()=>({revalidateSocietyAnalytics:vi.fn()}));
const prive={...pro,quality:"private",operation:"personal",clause:"excluded"};
beforeAll(async()=>{
 const db=pg.prisma;
 await db.society.update({where:{id:"s"},data:{siret:"12345678901234",vatNumber:"FR12123456789",email:"test@example.invalid"}});
 await db.tenant.update({where:{id:"part"},data:{personalAddress:"1 rue Test, 69002 Lyon"}});
 await db.tenant.update({where:{id:"absent"},data:{companyAddress:"2 rue Test, 69002 Lyon"}});
 for(const id of ['part','absent','simple'])await db.lease.create({data:{id,tenantId:id==="simple"?"part":id,societyId:"s",lotId:"lot",leaseType:id==="simple"?"HABITATION":"COMMERCIAL_369",startDate:new Date("2026-01-01"),endDate:new Date("2035-01-01"),baseRentHT:100,currentRentHT:100,depositAmount:0}});
 for(const [id,leaseId] of [['particulier','simple'],['particulierCommerce','part'],['particulierInconnu',null],['proSansId','absent'],['refus-simple','simple'],['refus-commerce','part'],['refus-inconnu',null]] as const){
 await db.depositReservation.create({data:{invoiceId:id,societyId:"s",invoiceNumber:"TEST-"+id,state:"READY"}});
 await db.invoice.create({data:{id,leaseId,invoiceNumber:"TEST-"+id,societyId:"s",tenantId:id==="proSansId"?"absent":"part",invoiceType:"APPEL_LOYER",totalHT:100,totalVAT:20,totalTTC:120,issueDate:new Date("2026-10-01"),dueDate:new Date("2026-10-05"),lines:{create:{id,label:"Service fictif",unitPrice:100,totalHT:100,totalVAT:20,vatRate:20,totalTTC:120}}}});
 }
});
for(const id of ['particulier','particulierCommerce','particulierInconnu','proSansId','refus-simple','refus-commerce','refus-inconnu']){
 it(id+" décision, correction, retrait, revalidation et capture unique",async()=>{
 sink.mockClear();
 const decision=(d:unknown)=>version(id).then(v=>reviewInvoice('s',id,v,d));
 const stop=async()=>{const out=await submitInvoice("s",id);expect(out.success).toBe(false);expect(sink).not.toHaveBeenCalled()};
 const db=pg.prisma;
 if(id==='particulier'||id==='refus-simple'){
 expect(await emissionClearance("s",id)).toMatchObject({required:false,mode:"none"});
 expect(await decision(pro)).toBe(false);
 await db.invoice.update({where:{id},data:{note:"Condition à examiner"}});
 }
 await stop();
 expect(await decision(pro)).toBe(false);
 if(id==='proSansId'){
 expect(await decision(prive)).toBe(false);
 await db.tenant.update({where:{id:'absent'},data:{siren:'987654321'}});
 await stop();
 expect(await decision(prive)).toBe(false);
 }
 const choix=id==='proSansId'?pro:prive;
 expect(await decision({...choix,evidence:''})).toBe(false);
 expect(await decision(choix)).toBe(true);
 expect(await decision(null)).toBe(true);
 await stop();
 expect(await decision(choix)).toBe(true);
 await db.invoiceLine.update({where:{id},data:{label:"Libellé corrigé"}});
 await stop();
 expect(await decision(choix)).toBe(true);
 if(id.startsWith("refus-")){
   sink.mockResolvedValueOnce(Response.json({http_status_code:400,message:"fictif"},{status:400}));
   expect((await submitInvoice("s",id)).success).toBe(false);
   expect(sink).toHaveBeenCalledTimes(1);
   expect((await db.invoice.findUniqueOrThrow({where:{id}})).einvoiceXmlUrl).toBeNull();
   sink.mockClear();
   await stop();
   expect(await db.depositReservation.findUnique({where:{invoiceId:id}})).toMatchObject({state:"REJECTED",attempt:1});
   return;
 }
 expect(await submitInvoice("s",id)).toMatchObject({success:true,data:{flowId:"42"}});
 expect((await db.invoice.findUniqueOrThrow({where:{id}})).einvoiceXmlUrl).toBe("42");
 expect(sink).toHaveBeenCalledTimes(1);
 const [url,opts]=sink.mock.calls[0];
 expect(url).toBe("https://simulation.invalid/v1.beta/invoices"+(id==="proSansId"?"":"?processing_rule=B2C"));
 expect(opts.method).toBe("POST");
 let buf: Buffer;
 if(id==="proSansId"){
   const form=opts.body as FormData;
   expect([...form.keys()]).toEqual(["file"]);
   const file=form.get("file") as File;
   expect(file.type).toBe("application/xml");
   buf=Buffer.from(await file.arrayBuffer());
 }else{
   expect(new Headers(opts.headers).get("Content-Type")).toBe("application/xml");
   expect(opts.body).toBeInstanceOf(Uint8Array);
   buf=Buffer.from(opts.body as Uint8Array);
 }
 const xml=buf.toString("utf8");
 if(process.env.MYGESTIA_FICTIVE_XML_DIR)writeFileSync(process.env.MYGESTIA_FICTIVE_XML_DIR+"/"+id+".xml",buf,{flag:"wx",mode:0o600});
 if(id==='proSansId'){
 expect(xml).toContain('>987654321<');
 expect(xml).not.toContain('>B2C<');
 for(const code of ['PMT','PMD','AAB'])expect(xml).toContain('>'+code+'<');
 expect(xml).toContain('40 €');
 }else{
 expect(opts.redirect).toBe('error');
 expect(xml).toContain('>B2C<');
 expect(xml).not.toMatch(/>(PMD|PMT|AAB)<|000000000<|40 €|pénalité/i);
 }
 const trace=await db.auditLog.findMany({where:{entity:"InvoicePaymentReviewV1",entityId:id,userId:'agent'}});
 expect(trace).toHaveLength(4);
 expect(trace.filter(r=>(r.details as {decision:unknown}).decision===null)).toHaveLength(1);
 console.log(id, '4 traces de revue dont un retrait, 1 accusé simulé',id==='proSansId'?'professionnel après correction':'particulier');
 });
}
