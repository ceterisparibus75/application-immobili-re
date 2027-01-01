// Banc privé local seulement. Aucun transport HTTP sortant.
import assert from "node:assert/strict";
import fs from "node:fs";
import crypto from "node:crypto";
import {dirname} from "node:path";
import {PDFDocument} from "pdf-lib";
const { D, PGHOST, PGPORT, PGDATABASE } = process.env;
assert.match(D, /^\/private\/tmp\/qaPDF\.[A-Za-z0-9]+(\/run[0-9]+)?$/);
assert.equal(D, PGHOST);
assert.equal(PGPORT, "54960");
assert.equal(PGDATABASE, "profs20");
assert.equal(fs.statSync(D).mode & 0o077, 0);
const stage = process.argv[2];
assert.ok(["seed","activity","restore","restart"].includes(stage));
const list = ["A","B","C","D","E","F"];
const url = (role, secret) => "postgresql://" + role + (secret ? ":" + secret : "") +
  "@localhost:" + PGPORT + "/" + PGDATABASE + "?host=" + encodeURIComponent(D);
const root = D + (["seed","activity"].includes(stage) ? "/objets" : "/reprise");
const env = process.env;
Object.assign(env, { AUTH_URL:"https://localhost.invalid", RESEND_API_KEY:"fictif",EMAIL_FROM:"test@example.invalid",DATABASE_URL: url("test92"), DIRECT_URL: url("test92"), NEXT_PUBLIC_SUPABASE_URL:"https://storage.invalid",
  SUPABASE_SERVICE_ROLE_KEY: "local-fictif", SUPABASE_STORAGE_BUCKET: "documents", AUTH_SECRET: crypto.randomBytes(40).toString("hex"),
  ENCRYPTION_KEY: crypto.randomBytes(32).toString("hex") });
let gets=0, puts=0;
function path(p) {
  assert.match(p,/^quittances\/[A-F]\/2026\/[a-f0-9-]+\.pdf$/);
  return root + "/" + p;
}
global.fetch = async (input) => {
  const u = new URL(input.url ?? input);console.log("stockage local",u.origin==="https://storage.invalid");
  assert.equal(u.origin, "https://storage.invalid");
  const file=path(u.pathname.replace(/^\/storage\/v1\/object\/(?:authenticated\/)?documents\//,""));
  gets++;
  return new Response(fs.readFileSync(file),{headers:{"Content-Type":"application/pdf"}});
};
const generated=await import("../../src/generated/prisma/client/index.js");
const { PrismaClient }=generated.default ?? generated;
const { PrismaPg }=await import("@prisma/adapter-pg");
const db=new PrismaClient({adapter:new PrismaPg({connectionString:env.DATABASE_URL})});
const { archivePdf }=await import("../../src/lib/pdf-archive.ts");
const { readInvoiceOriginal }=await import("../../src/lib/invoice-original.ts");
const { withPdfEvidence, withPdfWriter }=await import("../../src/lib/pdf-evidence-db.ts");
const phase = stage==="activity";
async function main(){
 const [server]=await db.$queryRawUnsafe("SELECT current_user AS usr,inet_server_addr() IS NULL AND current_setting('listen_addresses')='' AS isolated,current_setting('data_directory') AS dir");
 assert.equal(server.usr,"test92");assert.equal(server.isolated,true);
 assert.equal(server.dir,D+(['seed','activity'].includes(stage)?'/principal':'/second'));
 if(stage==="seed"){
   assert.equal(await db.society.count(),0);
   for(const a of list){
     const pdf=await PDFDocument.create();
     pdf.addPage().drawText("QUITTANCE FICTIVE TEST-"+a+"41");
     fs.writeFileSync(D+"/test-"+a+".pdf",await pdf.save(),{flag:"wx"});
     await db.society.create({data:{id:a,name:"Recette "+a,legalForm:"SCI",addressLine1:"Test",city:"Test",postalCode:"00000",taxRegime:"IS",vatRegime:"FRANCHISE"}});
     await db.tenant.create({data:{id:"T"+a,societyId:a,entityType:"PERSONNE_PHYSIQUE",firstName:"Essai",lastName:a,email:a+"@example.invalid"}});
     for(const n of [41,43])await db.invoice.create({data:{id:a+n,societyId:a,tenantId:"T"+a,invoiceNumber:"TEST-"+a+n,invoiceType:"QUITTANCE",status:"PAYE",issueDate:new Date("2026-12-01Z"),dueDate:new Date("2026-12-10Z"),totalHT:100,totalVAT:0,totalTTC:100}});
   }
   console.log("6 sociétés fictives, 12 factures");return;
 }
 const keys=JSON.parse(fs.readFileSync(D+"/local.json","utf8"));
 for(const [kind,name] of [["w","PDF_WRITER_PROFILES"],["r","PDF_EVIDENCE_PROFILES"]]){
   env[name]=JSON.stringify(list.map(society=>{
     const role="pdf_"+kind+"_"+crypto.createHash("md5").update(society).digest("hex").slice(0,24);
     assert.match(keys[role],/^[a-f0-9]{64}$/);
     return {society,role,url:url(role,keys[role])};
   }));
 }
 const upload = {storage:{from:()=>({upload:async(p,b)=>{
    const f=path(p);fs.mkdirSync(dirname(f),{recursive:true});fs.writeFileSync(f,b,{flag:"wx"});puts++;return {error:null};
 }})}};
 let interrupted=0,denied=0,lost=0;
 const failure={storage:{from:()=>({upload:async(p,b)=>{
    interrupted++;
    if (p.match(/^quittances\/[ACE]\//)) {
      const file=path(p);
      fs.mkdirSync(dirname(file),{recursive:true});
      fs.writeFileSync(file,b,{flag:"wx"});
      lost++;
      throw new Error("Accusé perdu après dépôt fictif");
    }
    return {error:true};
  }})}};
 for(const a of list){
   const bytes=fs.readFileSync(D+"/test-"+a+".pdf");
   const subject = n=>db.invoice.findUniqueOrThrow({where:{id:a+n}});
   const inv=await subject(41),pending=await subject(43);
   if(phase){
     const doIt=()=>archivePdf(upload,"documents",inv,bytes,"Test.pdf","generation");
     const results=await Promise.allSettled([doIt(),doIt()]);
     if(results.every(r=>r.status==="rejected"))throw results[0].reason;
     assert.equal(results.filter(r=>r.status==="fulfilled").length,1);
     await assert.rejects(archivePdf(failure,"documents",pending,bytes,"Test.pdf","generation"));
   }
   const count=interrupted;
   await assert.rejects(archivePdf(failure,"documents",pending,bytes,"Test.pdf","generation"));
   assert.equal(count,interrupted);
   const fresh=await subject(41);
   const content=await readInvoiceOriginal(fresh);assert.ok(content,"lecture indisponible");assert.ok(bytes.equals(Buffer.from(content)));
   const visible=async tx=>tx.$queryRawUnsafe('SELECT (SELECT count(*)::int FROM lct_private.pdf_closed) c,(SELECT count(*)::int FROM lct_private.pdf_pending) p');
   for(const run of [withPdfEvidence,withPdfWriter]){
     const rows=await run(a,a+"41",visible);
     assert.deepEqual(rows,[{c:1,p:1}]);
   }
   for(const b of list.filter(x=>x!==a)){
     const before=gets;
     assert.equal(await readInvoiceOriginal({...fresh,societyId:b}),null);
     assert.equal(gets,before);
     let called=false;
     await assert.rejects(withPdfWriter(b,a+"41",async()=>{called=true;}));
     assert.equal(called,false);denied+=2;
   }
 }
 const id="A41";
 const reader=env.PDF_EVIDENCE_PROFILES, writer=env.PDF_WRITER_PROFILES;
 try {
   delete env.PDF_EVIDENCE_PROFILES;
   delete env.PDF_WRITER_PROFILES;
   const subject=await db.invoice.findUniqueOrThrow({where:{id}});
   assert.equal(await readInvoiceOriginal(subject),null);
   await assert.rejects(withPdfWriter("A",id,async()=>true));
 } finally {
   env.PDF_EVIDENCE_PROFILES=reader;
   env.PDF_WRITER_PROFILES=writer;
 }
 console.log("Profil absent, deux refus sans substitution du compte général");
 assert.equal(gets,6);assert.equal(denied,60);assert.equal(puts,phase?6:0);assert.equal(interrupted,phase?6:0);
 assert.equal(lost,phase?3:0);
 console.log(stage, {gets,puts,denied,interrupted,lost,blockedReplays:6,scopedCounts:12});
}
main().catch(e=>{console.error(e.name,e.code, e.stack?.match(/essai-profils.mjs:\d+/)?.[0]);process.exitCode=1;}).finally(()=>db.$disconnect());
