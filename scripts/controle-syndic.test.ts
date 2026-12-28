// @vitest-environment node
import {it,expect,vi} from "vitest";
import {PGlite} from "@electric-sql/pglite";
import {mkdtemp} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {PDFDocument} from "pdf-lib";
import {renderToStaticMarkup} from "react-dom/server";
import {createRequire} from "node:module";
const {JSDOM}: {JSDOM:new (html:string)=>{window:{document:Document}}}=createRequire(import.meta.url)("jsdom");
import {hash} from "../src/lib/cloud-drive/providers";
import {initializeFixture,bindFixture,receive} from "./reception-locale";
import {receptionCommune,attribuer} from "../src/app/(app)/banque/factures-fournisseurs/reception-commune";
import {GET} from "../src/app/(app)/banque/factures-fournisseurs/original/route";
const state=vi.hoisted(()=>({user:"client",active:"A",transaction:vi.fn()}));
vi.mock("@/lib/auth-session",()=>({getFullSession:async()=>state.user?{user:{id:state.user}}:null}));
vi.mock("@/lib/active-society",()=>({getOptionalAccessibleActiveSocietyId:async()=>state.active}));
vi.mock("@/lib/prisma",()=>({prisma:{$transaction:state.transaction}}));
vi.mock("next/navigation",()=>({redirect:(url:string)=>url}));
vi.mock("next/cache",()=>({revalidatePath:vi.fn()}));

import {beforeAll,afterAll} from "vitest";
import type {RecoveryItem} from "../src/lib/supplier-recovery-plan";
const companies=[{id:"A",name:"Demo Nord",siren:"000000011"},{id:"B",name:"Demo Sud",siren:"000000012"}];
const folders={drop:"imports",check:"revue",done:"fin"};
const ctx={actor:"client",provider:"google" as const,account:"simulation",drop:folders.drop,
 box:{client:"client",mailbox:"boite",enabled:true,companies},
 access:{client:"client",mailbox:"boite",canReview:true,allowed:["A","B"]},
 known:[] as RecoveryItem[],contacts:[{sender:"fictif@demo.invalid",issuer:"Demo"}]};
let db:PGlite,path:string;
const writes:string[]=[];
const docs:Record<string,Buffer>={};
type Parsed=NonNullable<Awaited<ReturnType<Parameters<typeof receive>[4]>>>;
const meta=new Map<string,Parsed>();
const stamp=(id:string)=>hash(JSON.stringify([hash(docs[id])]));
const source={
 identity:async()=>({provider:ctx.provider,account:ctx.account}),
 evidence:async(id:string)=>({id,account:ctx.account,sender:ctx.contacts[0].sender,verified:!id.startsWith("doute"),fingerprint:stamp(id)}),
 list:async()=>Object.keys(docs),
 read:async(id:string)=>({place:folders.drop,fingerprint:stamp(id),flags:"",files:[
 {name:"essai.pdf",bytes:docs[id],hash:hash(docs[id])}]})
};
async function add(id:string,recipients:typeof companies,cents:number,kind:"invoice"|"call"="invoice"){
 const doc=await PDFDocument.create();doc.addPage().drawText("Fiction "+id);
 docs[id]=Buffer.from(await doc.save());
 meta.set(hash(docs[id]),{recipients,item:{kind,issuer:"Demo",reference:id,date:"2026-03-05",cents,currency:"EUR",
 ...(kind==="call"?{building:"Immeuble",period:"T2",lot:"4"}:{})}});
}
const run=()=>receive(db,()=>ctx,source,folders,async b=>meta.get(hash(b))??null);
const page=async(compact=false)=>renderToStaticMarkup(await receptionCommune(state.active,compact));
const find=async(id:string)=>[...new JSDOM(await page()).window.document.querySelectorAll("article")].find(a=>a.querySelector("h3")!.textContent!.endsWith("· "+id))!;
async function form(id:string,society:string,reason:string){
 const f=new FormData();
 for(const x of (await find(id)).querySelectorAll("input"))f.set(x.name,x.value);
 f.set("society",society);f.set("reason",reason);return f;
}
const download=async(id:string)=>GET(new Request("http://localhost/banque/factures-fournisseurs/original?id="+hash(docs[id])));
const history=async()=> (await db.query("SELECT actor,society,reason,decided::text FROM mg_reception.assignment ORDER BY decided")).rows;
beforeAll(async()=>{
 path=await mkdtemp(join(tmpdir(),"indep-file-"));db=new PGlite(path);
 state.transaction.mockImplementation(fn=>db.transaction(tx=>fn({
 $queryRaw:async(sql:TemplateStringsArray,...values:string[])=>{
 const statement=sql.reduce((s,p,i)=>s+"$"+i+p);
 if(!statement.trim().startsWith("SELECT"))writes.push(statement.trim().split(/\s+/).slice(0,3).join(" "));
 return (await tx.query(statement,values)).rows;
 }})));
 await initializeFixture(db);await bindFixture(db,ctx);vi.stubEnv("MG_SHARED_RECEIPTS","1");
 await add("F1",[companies[0]],10400);await add("Libre",[],11500);
 await add("Mixte",companies,11800);await add("doute1",[companies[1]],13100);
 await add("C1",[companies[1]],15600,"call");
 const original=meta.get(hash(docs.C1))!.item;
 ctx.known.push({...original,source:"syndic",id:"archive",society:"B",billedTo:"B",sha256:hash(docs.C1),settlement:"partial"});
 await run();
},30000);
afterAll(async()=>{vi.unstubAllEnvs();await db.close()});
it("01 lien, compteur, blocages et pièce sans destinataire",async()=>{
 expect(await page(true)).toContain("/banque/factures-fournisseurs#reception-commune");
 expect(await page(true)).toContain("5 pièce(s) à examiner");
 for(const [id,motif] of [["Mixte","Destinataire contradictoire"],["doute1","Expéditeur à vérifier"]]){
 const a=await find(id);expect(a.textContent).toContain(motif);expect(a.querySelector("form")).toBeNull();
 }
 expect((await find("Libre")).querySelectorAll("option")).toHaveLength(3);
 expect((await find("F1")).querySelectorAll("option")).toHaveLength(2);
});
it("02 autre utilisateur et compte désigné inactif",async()=>{
 const f=await form("F1","A","Original du cas F1");
 async function denied(){
 expect(await page()).toBe("");expect((await download("F1")).status).toBe(404);
 expect(await attribuer(f)).toContain("verifier");
 }
 try{state.user="tiers";await denied();state.user="client";
 await db.exec('UPDATE "User" SET "isActive"=false');await denied();
 }finally{state.user="client";await db.exec('UPDATE "User" SET "isActive"=true')}
 expect(await history()).toEqual([]);
});
it("03 motif vide et formulaire périmé après seconde provenance",async()=>{
 expect(await attribuer(await form("F1","A","     "))).toContain("verifier");
 const old=await form("F1","A","Vu sur le document F1");
 docs.autre=docs.F1;await run();expect(await attribuer(old)).toContain("verifier");
 expect(await history()).toEqual([]);
});
it("04 attribution unique et reprise à froid sans nouvelle relève",async()=>{
 const f=await form("F1","A","Destinataire A sur original");
 expect(await attribuer(f)).not.toContain("verifier");expect(await attribuer(f)).toContain("verifier");
 const first=await history();expect(first).toHaveLength(1);
 expect(first[0]).toMatchObject({actor:"client",society:"A",reason:"Destinataire A sur original",decided:expect.any(String)});
 await db.close();db=new PGlite(path);
 expect(await history()).toEqual(first);expect(await page(true)).toContain("4 pièce(s) à examiner");
 const a=await find("F1");expect(a.textContent).toContain("Attribution enregistrée · Demo Nord");expect(a.textContent).toContain("Destinataire A sur original");
 expect(a.textContent).toContain("2 trace(s)");expect(a.querySelector("form")).toBeNull();
 for(const id of Object.keys(docs))expect(Buffer.from(await (await download(id)).arrayBuffer())).toEqual(docs[id]);
 expect(writes).toEqual(["INSERT INTO mg_reception.assignment(client,box,digest,society,actor,reason)"]);
},20000);
it("05 nouvelle provenance douteuse après décision, conservation de l’historique",async()=>{
 const before=await history();docs.doute2=docs.F1;await run();
 const a=await find("F1");expect(a.textContent).toContain("Bloquée · Expéditeur à vérifier");expect(a.textContent).toContain("Attribution enregistrée");
 expect(await page(true)).toContain("5 pièce(s) à examiner");expect(await history()).toEqual(before);
});
it("06 liaison suspendue, consultation conservée, attribution refusée",async()=>{
 const f=await form("Libre","B","Original à vérifier");
 try{await db.exec("UPDATE mg_reception.source_box SET enabled=false");
 expect(await page()).toContain("Collecte suspendue");expect((await find("Libre")).querySelector("form")).toBeNull();
 expect(await attribuer(f)).toContain("verifier");expect((await download("Libre")).status).toBe(200);
 }finally{await db.exec("UPDATE mg_reception.source_box SET enabled=true")}
});
it("07 appel syndic avec paiement partiel suspendu, même après redémarrage",async()=>{
 const row=(await run()).queues[1].rows.find(r=>r.reference==="C1")!;
 expect(row.queue).toBe("suspendre");
 expect(row.links[0]).toMatchObject({source:"syndic",reason:"empreinte",settlement:"partial"});
 await db.close();db=new PGlite(path);
 const a=await find("C1");
 expect(a.querySelector("form")).toBeNull();
 for(const reason of ["syndic","contrôle bancaire requis","règlement partiel"]) expect(a.textContent).toContain(reason);
 expect(await page(true)).toContain("5 pièce(s) à examiner");
 expect(await history()).toHaveLength(1);
 expect(writes.every(s=>s.startsWith("INSERT INTO mg_reception.assignment("))).toBe(true);
});
it("08 aucun classement sans rapprochement ni preuve, aucun règlement créé",async()=>{
 const entry=ctx.known[0];
 ctx.known=[];await run();
 expect((await find("C1")).textContent).toContain("Rapprochement antérieur");
 ctx.known=[{...entry,settlement:"recorded"}];await run();
 const stale=await form("C1","B","Rapprochement contrôlé");
 expect(stale.get("mode")).toBe("file");
 expect(await attribuer(stale)).toContain("verifier");
 stale.set("proof","RELEVE-TEST");
 ctx.known=[entry];await run();
 expect(await attribuer(stale)).toContain("verifier");
 expect(await page(true)).toContain("5 pièce(s) à examiner");
 ctx.known=[{...entry,settlement:"recorded"}];await run();
 const f=await form("C1","B","Rapprochement contrôlé");f.set("proof","RELEVE-TEST");
 expect(await attribuer(f)).not.toContain("verifier");
 expect(await attribuer(f)).toContain("verifier");
 await db.close();db=new PGlite(path);await run();
 expect((await find("C1")).textContent).toContain("Classée avec preuve");
 expect(await page(true)).toContain("4 pièce(s) à examiner");
 expect(await history()).toHaveLength(1);
 expect((await db.query("SELECT target,actor,proof FROM mg_reception.filing")).rows)
   .toEqual([{target:"archive",actor:"client",proof:"RELEVE-TEST"}]);
 await add("C1-bis",[companies[1]],16300,"call");
 meta.get(hash(docs["C1-bis"]))!.item.reference="C1";
 await run();
 expect((await find("C1")).textContent).toContain("vérifier le doublon");
 expect(await page(true)).toContain("6 pièce(s) à examiner");
 ctx.known=[entry];await run();
 expect(await page(true)).toContain("6 pièce(s) à examiner");
 expect((await find("C1")).querySelector("form")).toBeNull();
});
it("09 nouvelle alerte après attribution, décision conservée",async()=>{
 const f=await form("Libre","A","Contrôle de la pièce originale");
 expect(await attribuer(f)).not.toContain("verifier");
 const old=await history();
 ctx.known.push({...meta.get(hash(docs.Libre))!.item,sha256:hash(docs.Libre),source:"supplier",
   billedTo:"A",society:"A",id:"trace2",settlement:"partial"});
 await run();
 expect((await find("Libre")).textContent).toContain("règlement partiel");
 expect(await page(true)).toContain("6 pièce(s) à examiner");
 expect(await history()).toEqual(old);
});
