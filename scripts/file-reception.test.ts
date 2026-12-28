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

it("message → À traiter → original → attribution humaine → reprise et retrait des droits",async()=>{
 const path=await mkdtemp(join(tmpdir(),"file-fictive-"));
 let db=new PGlite(path);
 state.transaction.mockImplementation(fn=>db.transaction(tx=>fn({
   $queryRaw:async(sql:TemplateStringsArray,...values:string[])=>(await tx.query(
     sql.reduce((s,p,i)=>s+"$"+i+p),values)).rows
 })));
 const companies=[{id:"A",name:"Exemple Nord",siren:"000000001"},{id:"B",name:"Exemple Sud",siren:"000000002"}];
 const folders={drop:"imports",check:"revue",done:"fin"};
 const ctx={actor:"client",provider:"google" as const,account:"boite-fictive",drop:folders.drop,
   box:{client:"client",mailbox:"boite",enabled:true,companies},
   access:{client:"client",mailbox:"boite",canReview:true,allowed:["A","B"]},
   known:[],contacts:[{sender:"contact@exemple.invalid",issuer:"Test"}]};
 const page=async(compact=false)=>renderToStaticMarkup(await receptionCommune(state.active,compact));
 try{
   await initializeFixture(db);
   await bindFixture(db,ctx);

   expect(await page()).toBe("");
   vi.stubEnv("MG_SHARED_RECEIPTS","1");
   expect(await page()).toContain("Aucun relevé complet");
   const pdf=await PDFDocument.create();
   pdf.addPage().drawText("Fiction - justificatif B - FAC-55");
   const bytes=Buffer.from(await pdf.save());
   const docs:Record<string,Buffer>={m1:bytes,m2:bytes,m3:Buffer.from("blocage")};
   const parts=(id:string)=>id==="m1"?[bytes,bytes]:[docs[id]];
   const stamp=(id:string)=>hash(JSON.stringify(parts(id).map(f=>hash(f))));
   const source={
     identity:async()=>({provider:ctx.provider,account:ctx.account}),
     evidence:async(id:string)=>({id,account:ctx.account,sender:ctx.contacts[0].sender,verified:true,fingerprint:stamp(id)}),
     list:async()=>Object.keys(docs),
     read:async(id:string)=>({place:folders.drop,fingerprint:stamp(id),flags:"",files:parts(id).map((part,i)=>({name:i+".pdf",bytes:part,hash:hash(part)}))})
   };
   const run=()=>receive(db,()=>ctx,source,folders,async b=>b.equals(bytes)?{
     recipients:[],item:{kind:"invoice",issuer:"Test",reference:"FAC-55",date:"2026-01-25",cents:12500,currency:"EUR"}
   }:null);
   await run();
   expect(await page(true)).toContain("2 pièce(s) à examiner");
   const html=await page();
   expect(html).toContain("Dernier relevé complet");
   expect(html).toContain("Document illisible");
   expect(html).toContain("3 trace(s)");
   expect(html).toContain("positions 1, 2");
   const dom=new JSDOM(html).window.document;
   expect(dom.forms).toHaveLength(1);
   const form=new FormData();
   const panel=dom.forms[0];
   for(const input of panel.querySelectorAll("input"))form.set(input.name,input.value);
   expect(panel.textContent).toContain("Exemple Sud");
   form.set("society","B");form.set("reason","Contrôle du justificatif B");
   const link=panel.closest("article")!.querySelector("a")!.getAttribute("href")!;
   const download=()=>GET(new Request("http://localhost"+link));
   expect(Buffer.from(await (await download()).arrayBuffer())).toEqual(bytes);
   const blocked=new FormData();
   for(const [k,v] of form)blocked.set(k,v);
   blocked.set("digest",hash(docs.m3));
   expect(await attribuer(blocked)).toContain("verifier");
   state.user="autre";
   expect(await page()).toBe("");
   expect((await download()).status).toBe(404);
   expect(await attribuer(form)).toContain("verifier");
   state.user="client";
   const results=await Promise.all([attribuer(form),attribuer(form)]);
   expect(results.filter(x=>String(x).includes("verifier"))).toHaveLength(1);
   await db.close();
   db=new PGlite(path);
   await run();
   expect(await page()).toContain("Attribution enregistrée · Exemple Sud");
   expect(await page(true)).toContain("1 pièce(s) à examiner");
   expect((await db.query("SELECT society,actor FROM mg_reception.assignment")).rows).toEqual([{society:"B",actor:"client"}]);
   expect((await db.query("SELECT digest FROM mg_reception.receipt")).rows).toHaveLength(2);
   expect(Buffer.from(await (await download()).arrayBuffer())).toEqual(bytes);
   await db.exec(`UPDATE "Society" SET "ownerId"='autre' WHERE id='B'`);
   expect(await page()).toBe("");
   await expect(run()).rejects.toThrow("Périmètre");
   await db.exec(`UPDATE "Society" SET "ownerId"='client' WHERE id='B'`);
   await db.exec('UPDATE mg_reception.source_box SET enabled=false');
   expect(await page()).toContain("Collecte suspendue");
   await db.exec(`UPDATE "Society" SET "isActive"=false WHERE id='B'`);
   expect(await page()).toBe("");
   expect((await download()).status).toBe(404);
   state.user="";
   expect(await page()).toBe("");
 }finally{vi.unstubAllEnvs();await db.close()}
});
