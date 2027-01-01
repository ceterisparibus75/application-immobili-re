// @vitest-environment node
import {beforeAll,afterAll,expect,it,vi} from "vitest";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import JSZip from "jszip";
import { NextRequest } from "next/server";
import { createPgliteDatabase, type PgliteDatabase } from "./pglite-database";
import { emissionClearance, inspectClearance, matchesInvoice } from "@/lib/invoice-clearance";
import {reviewInvoice} from "@/actions/invoice-clearance";
import {POST} from "@/app/api/invoices/[id]/send-email/route";
import {GET} from "@/app/api/invoices/[id]/pdf/route";

const state=vi.hoisted(()=>({db:null as unknown, write:true, sends:[] as string[], during: null as null|(()=>Promise<void>)}));
// PGlite couvre les décisions métier. Les profils et privilèges sont testés sur PostgreSQL natif.
vi.mock("@/lib/pdf-evidence-db",()=>({
  withPdfWriter:(_s:string,_i:string,fn:(tx:unknown)=>Promise<unknown>)=>(state.db as PgliteDatabase["prisma"]).$transaction(fn),
  withPdfEvidence:(_s:string,_i:string,fn:(tx:unknown)=>Promise<unknown>)=>(state.db as PgliteDatabase["prisma"]).$transaction(fn),
}));
vi.mock("@/lib/prisma",()=>({get prisma(){return state.db;}}));
vi.mock("@/lib/action-society",()=>({requireSocietyActionContext:async()=>{
  if (!state.write) throw Error("lecture");
  return {userId:"agent"};
}}));
vi.mock("@/lib/api-society",()=>({requireActiveSocietyRouteContext:()=>({societyId:"s",userId:"agent"})}));
vi.mock("next/cache",()=>({revalidatePath:vi.fn()}));
vi.mock("@/lib/audit",()=>({createAuditLog:vi.fn()}));
vi.mock("@/lib/env",()=>({env:{NEXT_PUBLIC_SUPABASE_URL:"http://localhost",SUPABASE_SERVICE_ROLE_KEY:"test"}}));
vi.mock("@supabase/supabase-js",()=>({createClient:()=>({storage:{from:()=>({download:async()=>({data:new Blob(["%PDF-archive"])})})}})}));
vi.mock("@/lib/invoice-bank-details",()=>({resolveInvoiceBankDetails:()=>({})}));
vi.mock("@/lib/tenant-balances",()=>({resolveInvoicePreviousBalance:()=>0}));
vi.mock("@/lib/email-copy",()=>({getAllEmailCopyBcc:()=>[]}));
vi.mock("@/lib/tenant-email-routing",()=>({getMandataireBccEmails:()=>[]}));
vi.mock("@/lib/email-quota",()=>({emailQuotaResponse:()=>null}));
vi.mock("@/lib/rent-issue-check",()=>({invoiceRentRefusal:()=>null}));
vi.mock("@/lib/pdf-archive",()=>({PdfReservationConflict:class extends Error{},archivePdf:async(_storage:unknown,_bucket:string,invoice:{id:string})=>{
  const path="invoices/s/"+invoice.id+".pdf";
  await versionProof(invoice.id,path,"envoi");
  return {path,sha256:digest};
}}));
vi.mock("@/lib/invoice-pdf",()=>({InvoicePdf:()=>null}));
vi.mock("@react-pdf/renderer",()=>({renderToBuffer:async()=>{
  await state.during?.();
  return Buffer.from("%PDF-archive");
}}));
vi.mock("@/lib/email",()=>({sendInvoiceEmail:async({invoiceRef}:{invoiceRef:string})=>{
  state.sends.push(invoiceRef);
  const inv=await pg.prisma.invoice.findUniqueOrThrow({where:{id:invoiceRef}});
  const proof=await pg.prisma.emailDeliveryProof.create({data:{
    societyId:"s",invoiceId:inv.id,entityId:inv.id,entityType:"INVOICE",tenantId:inv.tenantId,leaseId:inv.leaseId,
    sentAt:new Date("2025-01-01"),recipientEmail:"test@example.invalid",subject:"Essai",attachmentSha256:digest,
    attachmentStoragePath:"invoices/s/"+inv.id+".pdf",
  }});
  return {success:true,proofId:proof.id};
}}));
let pg:PgliteDatabase;
const digest=createHash("sha256").update("%PDF-archive").digest("hex");
async function versionProof(id:string,path:string,purpose:string) {
  const bound=await pg.prisma.invoice.findUniqueOrThrow({where:{id},select:{tenantId:true,leaseId:true}});
  await pg.prisma.auditLog.create({data:{societyId:"s",entity:"Invoice",entityId:id,action:"GENERATE_PDF",
    details:{...bound,format:"pdf-version",purpose,storagePath:path,sha256:digest,previous:null}}});
}
const date=new Date("2040-01-03T11:00:00Z");
beforeAll(async()=>{
  pg=await createPgliteDatabase();
  await pg.db.exec(readFileSync("src/test/pdf-pending.fixture.sql","utf8"));
  await pg.db.exec(readFileSync("src/test/pdf-guard.fixture.sql","utf8"));
  await pg.db.exec(readFileSync("src/test/pdf-closed.fixture.sql","utf8"));
  const db=state.db=pg.prisma;
  await db.user.create({data:{id:"agent",email:"agent@example.invalid",passwordHash:"disabled-fixture"}});
  await db.society.create({data:{id:"s",ownerId:"agent",name:"Exemple",addressLine1:"Rue fictive",postalCode:"69001",city:"Lyon",legalForm:"SAS",taxRegime:"IS",vatRegime:"TVA"}});
  for (const id of ["part","pro","absent"]) await db.tenant.create({data:{
    id,societyId:"s",email:id+"@example.invalid",entityType:id==="part"?"PERSONNE_PHYSIQUE":"PERSONNE_MORALE",
    ...(id==="part"?{firstName:"Test",lastName:"Fictif"}:{companyName:"Fictive",siren:id==="pro"?"123456789":null}),
  }});
  for(const id of ["mix","simple"])await db.lease.create({data:{
    id,societyId:"s",tenantId:id==="mix"?"pro":"part",lotId:"lot",leaseType:id==="mix"?"MIXTE":"HABITATION",
    startDate:new Date("2039-01-01"),endDate:new Date("2041-01-01"),baseRentHT:100,currentRentHT:100,depositAmount:0,
  }});
  for(const id of ["libre","mix","simple","absent","stale","course","archive","archive2","vide","depot","part","revue"]) {
    const leaseId=["mix","simple"].includes(id)?id:null;
    await db.invoice.create({data:{id,societyId:"s",invoiceNumber:id,tenantId:["part","simple"].includes(id)?"part":id==="absent"?"absent":"pro",
      invoiceType:leaseId?"APPEL_LOYER":id==="depot"?"DEPOT_DE_GARANTIE":"REFACTURATION",leaseId,
      ...(id.startsWith("archive")?{status:"ANNULEE",fileUrl:"invoices/s/"+id+".pdf"}:{}),
      totalHT:100,totalVAT:20,totalTTC:120,issueDate:date,dueDate:date,
      lines:{create:{id,label:id==="vide"?" ":"Exemple",unitPrice:100,totalHT:100,totalVAT:20,totalTTC:120}},
    }});
  }
  for(const id of ["archive","archive2"]) await versionProof(id,"invoices/s/"+id+".pdf","generation");
  await pg.db.exec("SET session_replication_role = origin");
},60000);
afterAll(async()=>pg?.close());
const send=(id:string)=>POST(new NextRequest("http://localhost",{method:"POST"}),{params:Promise.resolve({id})});
const pdf=(id:string)=>GET(new NextRequest("http://localhost"),{params:Promise.resolve({id})});
const pro={quality:"professional",operation:"business",clause:"standard",verified:true,evidence:"TEST-1"};
const version=async(id:string)=>(await inspectClearance("s",id))!.version;
it("bloque une identité lacunaire, un SIREN seul et un bail mixte",async()=>{
  for(const id of ["absent","libre","mix","part","vide"])expect((await send(id)).status).toBe(409);
  expect(await reviewInvoice("s","vide",await version("vide"),pro)).toBe(false);
  expect(await reviewInvoice("s","absent",await version("absent"),pro)).toBe(false);
  expect(state.sends).toEqual([]);
});
it("refuse absence de droit, autre société, clause ou opération incertaine",async()=>{
  const v=await version("libre");
  state.write=false;
  expect(await reviewInvoice("s","libre",v,pro)).toBe(false);
  state.write=true;
  expect(await reviewInvoice("autre","libre",v,pro)).toBe(false);
  for(const delta of [{operation:"personal"},{verified:false},{clause:"?"},{quality:"private"},{evidence:""}])
    expect(await reviewInvoice("s","libre",v,{...pro,...delta})).toBe(false);
});
it("trace l'accord individuel, refuse le rejeu, traite chaque élément du lot",async()=>{
  const v=await version("mix");
  expect(await reviewInvoice("s","mix",v,pro)).toBe(true);
  expect(await reviewInvoice("s","mix",v,pro)).toBe(false);
  const logs=await pg.prisma.auditLog.findMany({where:{entityId:"mix"}});
  expect(logs).toMatchObject([{userId:"agent",societyId:"s",createdAt:expect.any(Date),details:{decision:pro}}]);
  expect(state.sends).toEqual([]);
  const codes=[];
  for(const id of ["libre","simple","absent","mix","part"]) codes.push((await send(id)).status);
  expect(codes).toEqual([409,200,409,200,409]);
  expect(state.sends).toEqual(["simple","mix"]);
  expect((await emissionClearance("s","mix"))?.mode).toBe("professional");
});
it("préserve date et archive annulée, ne génère rien pour une pièce suspendue",async()=>{
  expect((await pdf("mix")).status).toBe(200);
  expect((await pdf("simple")).status).toBe(200);
  expect((await pdf("libre")).status).toBe(409);
  expect(await (await pdf("archive")).text()).toBe("%PDF-archive");
  expect((await pg.prisma.invoice.findUniqueOrThrow({where:{id:"simple"}})).issueDate).toEqual(date);
});
it("distingue particulier confirmé, retrait et dépôt hors champ",async()=>{
  expect((await pdf("part")).status).toBe(409);
  expect(await reviewInvoice("s","part",await version("part"),pro)).toBe(false);
  expect(await reviewInvoice("s","part",await version("part"),{...pro,quality:"private",operation:"personal",clause:"excluded"})).toBe(true);
  expect((await emissionClearance("s","part"))?.mode).toBe("none");
  expect(await reviewInvoice("s","part",await version("part"),null)).toBe(true);
  expect(await emissionClearance("s","part")).toBeNull();
  expect((await send("part")).status).toBe(409);
  expect((await emissionClearance("s","depot"))?.mode).toBe("none");
});
it("refuse fiche périmée et modification pendant la préparation",async()=>{
  const original=await pg.prisma.invoice.findUniqueOrThrow({where:{id:"stale"},include:{tenant:true,society:true,lines:true,lease:true}});
  const v=await version("stale");
  await pg.prisma.invoiceLine.update({where:{id:"stale"},data:{label:"Autre"}});
  expect(matchesInvoice((await inspectClearance("s","stale"))!,original)).toBe(false);
  expect(await reviewInvoice("s","stale",v,pro)).toBe(false);
  expect(await reviewInvoice("s","course",await version("course"),pro)).toBe(true);
  state.during=async()=>{await pg.prisma.invoice.update({where:{id:"course"},data:{note:"Nouvelle condition"}});};
  try {expect((await send("course")).status).toBe(409);} finally {state.during=null;}
  expect(state.sends).not.toContain("course");
});
it("une seule décision acceptée pour la version ouverte dans deux onglets",async()=>{
  const v=await version("revue");
  expect((await Promise.all([reviewInvoice("s","revue",v,pro),reviewInvoice("s","revue",v,pro)])).filter(Boolean)).toHaveLength(1);
});

it("conserve deux archives distinctes dans un export groupé",async()=>{
  const zip=new JSZip();
  for (const id of ["archive","archive2"]) {
    const response=await pdf(id);
    const file=response.headers.get("content-disposition")!.split("filename=")[1];
    zip.file(file,await response.arrayBuffer());
  }
  const exported=await JSZip.loadAsync(await zip.generateAsync({type:"nodebuffer"}));
  expect(Object.keys(exported.files)).toHaveLength(2);
});

it("LCT09 refuse un original sans empreinte et une preuve réaffectée",async()=>{
  await pg.prisma.$transaction(async tx=>{
    await tx.auditLog.updateMany({where:{entity:"Invoice",entityId:"archive"},data:{details:{}}});
    await tx.emailDeliveryProof.updateMany({where:{invoiceId:"mix"},data:{tenantId:"part"}});
  });
  expect((await pdf("archive")).status).toBe(409);
  expect((await pdf("mix")).status).toBe(409);
  expect((await pdf("archive2")).status).toBe(200);
});

it("réserve une seule génération avant rendu et dépôt",async()=>{
  const {archivePdf,PdfReservationConflict}=await vi.importActual<typeof import("@/lib/pdf-archive")>("@/lib/pdf-archive");
  const invoice=await pg.prisma.invoice.findUniqueOrThrow({where:{id:"depot"}});
  const upload=vi.fn().mockResolvedValue({error:null});
  const storage={storage:{from:()=>({upload})}} as never;
  const render=vi.fn(async()=>Buffer.from("%PDF-exemple"));
  const run=()=>archivePdf(storage,"documents",invoice,render,"test.pdf","generation");
  const results=await Promise.allSettled([run(),run()]);
  expect(results.filter(r=>r.status==="fulfilled")).toHaveLength(1);
  expect(results.find(r=>r.status==="rejected")?.reason).toBeInstanceOf(PdfReservationConflict);
  expect(render).toHaveBeenCalledTimes(1);
  expect(upload).toHaveBeenCalledTimes(1);
  const updated=await pg.prisma.invoice.findUniqueOrThrow({where:{id:invoice.id}});
  expect(updated.fileUrl).toBe(upload.mock.calls[0][0]);
  const logs=await pg.prisma.auditLog.findMany({where:{entity:"Invoice",entityId:invoice.id,action:"GENERATE_PDF"}});
  expect(logs).toHaveLength(1);
  expect(logs[0].details).toMatchObject({tenantId:invoice.tenantId,leaseId:invoice.leaseId,storagePath:updated.fileUrl});
});


it.each(["perte","sql","indisponible"])("dépôt incertain %s, aucun second objet",async(mode)=>{
  const {archivePdf}=await vi.importActual<typeof import("@/lib/pdf-archive")>("@/lib/pdf-archive");
  const db=pg.prisma;
  const id="incident-"+mode;
  const invoice=await db.invoice.create({data:{id,societyId:"s",tenantId:"pro",invoiceNumber:id,
    invoiceType:"DEPOT_DE_GARANTIE",totalHT:100,totalVAT:20,totalTTC:120,issueDate:date,dueDate:date}});
  const content=Buffer.from("%PDF-exemple");
  const objects=new Map<string,Buffer>();
  const upload=vi.fn(async(path:string,b:Buffer)=>{
    if(mode==="indisponible")return {error:true};
    objects.set(path,b);
    if(mode==="perte" && objects.size===1)throw Error("Réponse perdue");
    return {error:null};
  });
  const storage={storage:{from:()=>({upload})}} as never;
  const run=async(purpose:"generation"|"envoi")=>archivePdf(storage,"documents",
    await db.invoice.findUniqueOrThrow({where:{id}}),content,"test.pdf",purpose);
  if(mode==="sql")await db.$executeRawUnsafe(`ALTER TABLE "AuditLog" ADD CONSTRAINT essai_q4 CHECK ("entityId" IS DISTINCT FROM 'incident-sql' OR "details"->>'format' IS DISTINCT FROM 'pdf-version')`);
  try { await expect(run("generation")).rejects.toThrow(); }
  finally { if(mode==="sql")await db.$executeRawUnsafe('ALTER TABLE "AuditLog" DROP CONSTRAINT essai_q4'); }
  expect((await db.invoice.findUniqueOrThrow({where:{id}})).fileUrl).toBeNull();
  const logs=await db.auditLog.findMany({where:{entityId:id}});
  const retry=await Promise.allSettled([run("generation"),run("envoi")]);
  console.log(mode,"tentatives",upload.mock.calls.length,"objets",objects.size,"traces initiales",logs.length,retry.map(r=>r.status));
  expect(retry.map(r=>r.status)).toEqual(["rejected","rejected"]);
  expect(upload).toHaveBeenCalledTimes(1);
  const pending=await db.$queryRaw<{object_path:string}[]>`SELECT object_path FROM lct_private.pdf_pending WHERE society_id='s' AND invoice_id=${id}`;
  expect(pending).toEqual([{object_path:upload.mock.calls[0][0]}]);
  expect(objects.size).toBe(mode==="indisponible"?0:1);
  expect(logs).toHaveLength(1);
  expect(logs[0].details).toMatchObject({format:"pdf-reservation",tenantId:invoice.tenantId,leaseId:null,
    storagePath:upload.mock.calls[0][0],sha256:createHash("sha256").update(content).digest("hex")});
  expect(await db.auditLog.count({where:{entityId:id}})).toBe(1);
});

it("une version finalisée autorise un envoi distinct sans substitution de l'original",async()=>{
  const {archivePdf}=await vi.importActual<typeof import("@/lib/pdf-archive")>("@/lib/pdf-archive");
  const invoice=await pg.prisma.invoice.findUniqueOrThrow({where:{id:"depot"}});
  expect(invoice.fileUrl).toBeTruthy();
  const upload=vi.fn().mockResolvedValue({error:null});
  const storage={storage:{from:()=>({upload})}} as never;
  const sent=await archivePdf(storage,"documents",invoice,Buffer.from("%PDF-envoi"),"test.pdf","envoi");
  expect(sent.path).not.toBe(invoice.fileUrl);
  expect(await pg.prisma.$queryRaw`SELECT 1 FROM lct_private.pdf_pending WHERE society_id='s' AND invoice_id='depot'`).toEqual([]);
  expect((await pg.prisma.invoice.findUniqueOrThrow({where:{id:"depot"}})).fileUrl).toBe(invoice.fileUrl);
});

it.each(["APPEL_LOYER","QUITTANCE"] as const)("restitue %s après purge sans redéposer",async(invoiceType)=>{
  const db=pg.prisma;
  const {archivePdf}=await vi.importActual<typeof import("@/lib/pdf-archive")>("@/lib/pdf-archive");
  const id="clos-"+invoiceType;
  const invoice=await db.invoice.create({data:{
    id,societyId:"s",invoiceNumber:id,tenantId:"part",invoiceType,leaseId:"simple",
    status:"PAYE",totalHT:100,totalVAT:20,totalTTC:120,issueDate:date,dueDate:date,
  }});
  const upload=vi.fn().mockResolvedValue({error:null});
  const storage={storage:{from:()=>({upload})}} as never;
  const bytes=Buffer.from("%PDF-archive");
  const saved=await archivePdf(storage,"documents",invoice,bytes,"initial.pdf","generation");
  const read=async()=>{
    const r=await pdf(id);
    expect(r.status).toBe(200);
    expect(Buffer.from(await r.arrayBuffer())).toEqual(bytes);
  };
  await read();
  const cutoff=new Date(Date.now()-365*86400000);
  await db.auditLog.updateMany({where:{entityId:id},data:{createdAt:new Date(+cutoff-86400000)}});
  expect((await db.auditLog.deleteMany({where:{entityId:id,createdAt:{lt:cutoff}}})).count).toBe(2);
  await read();
  const update=(fileUrl:string|null)=>db.invoice.update({where:{id},data:{fileUrl}});
  const missing=await update(null);
  await expect(archivePdf(storage,"documents",missing,bytes,"autre.pdf","generation")).rejects.toThrow();
  expect(upload).toHaveBeenCalledTimes(1);
  await update(saved.path);
  await db.invoice.update({where:{id},data:{invoiceNumber:id+"-autre"}});
  expect((await pdf(id)).status).toBe(409);
  expect(await db.$queryRaw`SELECT invoice_id FROM lct_private.pdf_closed WHERE invoice_id=${id}`).toEqual([{invoice_id:id}]);
});
