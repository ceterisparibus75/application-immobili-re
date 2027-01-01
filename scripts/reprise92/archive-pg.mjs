// Exécuté par test-archive-pg.sh dans un cluster jetable. Aucune connexion externe.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { PDFDocument } from "pdf-lib";

const load = createRequire(import.meta.url);
const { PGHOST, PGPORT } = process.env;
assert.match(PGHOST, /^\/tmp\/archives-pg\.[a-zA-Z0-9]+$/);
assert.equal(PGPORT, "54967");
const url = role => `postgresql://${role}@localhost:${PGPORT}/postgres?host=${encodeURIComponent(PGHOST)}`;
process.env.DATABASE_URL = url("mygestia_app_server");
const role = "pdf_w_" + createHash("md5").update("A").digest("hex").slice(0,24);
process.env.PDF_WRITER_PROFILES = JSON.stringify([{ society:"A", role, url:url(role) }]);
const { prisma } = load("../../src/lib/prisma");
const { archivePdf } = load("../../src/lib/pdf-archive");
const { inspectClearance, recordClearance } = load("../../src/lib/invoice-clearance");
const { withPdfWriter } = load("../../src/lib/pdf-evidence-db");
const files = new Map();
const storage = { storage:{ from:()=>({ upload:async (p,b)=>{
  assert(!files.has(p));
  files.set(p,b);
  return {error:null};
} }) } };
function stub(name, exports) {
  const id = load.resolve(name);
  load.cache[id] = { id, filename:id, loaded:true, exports };
}
let duringRender;
async function render() {
  if (duringRender) await duringRender();
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText("Test PDF");
  return Buffer.from(await pdf.save());
}
stub("../../src/lib/api-society",{requireActiveSocietyRouteContext:async()=>({societyId:"A",userId:"U"})});
stub("../../src/lib/env",{env:{NEXT_PUBLIC_SUPABASE_URL:"https://example.invalid",SUPABASE_SERVICE_ROLE_KEY:"test"}});
stub("@supabase/supabase-js",{createClient:()=>storage});
stub("../../src/lib/invoice-pdf",{InvoicePdf:()=>null});
stub("@react-pdf/renderer",{renderToBuffer:render});
stub("../../src/lib/invoice-bank-details",{resolveInvoiceBankDetails:async()=>({})});
stub("../../src/lib/tenant-balances",{resolveInvoicePreviousBalance:async()=>0});
stub("../../src/lib/audit",{createAuditLog:async data=>prisma.auditLog.create({data})});
const { GET } = load("../../src/app/api/invoices/[id]/pdf/route");
const get = id=>GET({nextUrl:new URL("https://example.invalid/")},{params:Promise.resolve({id})});

async function seed(id,invoiceType) {
  const inv=await prisma.invoice.create({data:{
    id, societyId:"A",tenantId:"T",invoiceType,invoiceNumber:id,status:"VALIDEE",
    issueDate:new Date("2027-01-01Z"),dueDate:new Date("2027-02-01Z"),
    totalHT:100,totalVAT:0,totalTTC:100,
    lines:{create:{label:"Service",unitPrice:100,totalHT:100,totalVAT:0,totalTTC:100}}
  }});
  if(invoiceType!=="QUITTANCE") {
    const state=await inspectClearance("A",id);
    assert(await recordClearance("A",id,"U",state.version,{
      quality:"private",operation:"personal",clause:"excluded",verified:true,evidence:"TEST-01"
    }));
  }
  return inv;
}

async function main(){
  await prisma.society.create({data:{id:"A",name:"Test",legalForm:"SCI",addressLine1:"Test",city:"Test",postalCode:"00000",taxRegime:"IS",vatRegime:"FRANCHISE"}});
  await prisma.user.create({data:{id:"U",passwordHash:"disabled",email:"test@example.invalid"}});
  await prisma.tenant.create({data:{id:"T",societyId:"A",entityType:"PERSONNE_PHYSIQUE",firstName:"Test",lastName:"Test",email:"t@example.invalid"}});
  const sql = execFileSync("sh",["scripts/reprise92/installer.sh"],{encoding:"utf8"});
  execFileSync("psql",["-X","-v","ON_ERROR_STOP=1"],{input:sql+"\nALTER ROLE "+role+" LOGIN;"});
  await seed("F","REFACTURATION");
  const who = tx=>tx.$queryRaw`SELECT session_user::text AS login, current_user::text AS effective`;
  assert.deepEqual(await who(prisma),[{login:"mygestia_app_server",effective:"mygestia_app_server"}]);
  await withPdfWriter("A","F",async tx=>{
    assert.deepEqual(await who(tx),[{login:role,effective:role}]);
    const [r]=await tx.$queryRaw`SELECT has_column_privilege('public."Invoice"','totalHT','SELECT') AS price`;
    assert.equal(r.price,false);
    const [acl]=await tx.$queryRaw`SELECT has_function_privilege('public.mygestia_bank_text(text)','EXECUTE') AS classifier`;
    assert.equal(acl.classifier,false);
  });
  const result=await get("F");
  assert.equal(result.status,200);
  assert.deepEqual(Buffer.from(await result.arrayBuffer()),[...files.values()][0]);
  await seed("AV","AVOIR");
  assert.equal((await get("AV")).status,200);
  const bytes=await render();
  await archivePdf(storage,"documents",await seed("ENV","REFACTURATION"),bytes,"test.pdf","envoi");
  await archivePdf(storage,"documents",await seed("Q","QUITTANCE"),bytes,"test.pdf","generation");
  assert.equal(await prisma.document.count({where:{category:"quittance"}}),1);
  const receipt=await prisma.document.findFirstOrThrow({where:{category:"quittance"}});
  assert.equal(receipt.bankRestricted,false);
  const classified=await prisma.document.update({where:{id:receipt.id},data:{fullText:"Solde initial 100 nouveau solde 80 IBAN"}});
  assert.equal(classified.bankRestricted,true);
  assert.equal(files.size,4);
  console.log("Facture, avoir, archivage avant envoi simulé et quittance conformes");
  await seed("C","REFACTURATION");
  let blocked=false;
  duringRender=async()=>{
    await assert.rejects(prisma.$transaction(async tx=>{
      await tx.$executeRaw`SET LOCAL lock_timeout='200ms'`;
      await tx.$executeRaw`UPDATE "Invoice" SET "totalHT"=101 WHERE id='C'`;
    }),e=>JSON.stringify(e).includes("55P03") || e.message.includes("lock timeout"));
    blocked=true;
    await prisma.invoiceLine.updateMany({where:{invoiceId:"C"},data:{label:"Changement concurrent"}});
  };
  const conflict=await get("C");
  assert(blocked);
  assert.equal(conflict.status,409);
  assert.equal((await conflict.json()).error.code,"ORIGINAL_CONFLICT");
  assert.equal(files.size,4);
  assert.equal(await prisma.auditLog.count({where:{entityId:"C",action:"GENERATE_PDF"}}),0);
  assert.equal(execFileSync("psql",["-XAt","-c","SELECT count(*) FROM lct_private.pdf_pending"],{encoding:"utf8"}).trim(),"0");
  console.log("UPDATE bloqué sous verrou, changement de version refusé avant dépôt");
}
main().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>prisma.$disconnect());
