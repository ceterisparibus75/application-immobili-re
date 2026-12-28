// @vitest-environment node
import {it,expect,vi,afterEach} from "vitest";
import {PGlite} from "@electric-sql/pglite";
import {mkdtemp} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {PDFDocument} from "pdf-lib";
import {mailbox} from "../src/lib/mail-provider";
import {hash} from "../src/lib/cloud-drive/providers";
import {initializeFixture,bindFixture,receive,pending} from "./reception-locale";
const a={id:"A",name:"Exemple Nord",siren:"000000001"};
const b={id:"B",name:"Exemple Sud",siren:"000000002"};
const folders={drop:"imports",check:"review",done:"done"};
const session=(client="groupe")=>({
  actor:client,provider:"google" as const,account:"compte-"+client,drop:folders.drop,
  box:{client,mailbox:"boite",enabled:true,companies:[a,b]},
  access:{client,mailbox:"boite",canReview:true,allowed:["A","B"]},
  known:[],contacts:[{sender:"factures@exemple.invalid",issuer:"Test"}]
});
// Format exclusivement synthétique. Le titre n'est pas une preuve d'identité.
async function pdf(to:typeof a|null,ref:string,call=false){
  const doc=await PDFDocument.create();
  doc.addPage().drawText(ref);
  doc.setTitle(JSON.stringify({recipients:to?[to]:[],item:{
    issuer:"Test",reference:ref,date:"2026-10-10",kind:call?"call":"invoice",
    currency:"EUR",cents:10000,...(call?{lot:"1",building:"Sud",period:"T4"}:{})
  }}));
  return Buffer.from(await doc.save());
}
async function extract(bytes:Buffer){
  if(bytes.length<100) return null;
  return JSON.parse((await PDFDocument.load(bytes)).getTitle()!);
}
afterEach(()=>vi.unstubAllGlobals());
it("relève en lecture seule des PDF, arrêt entre messages, concurrence, réouverture et contrôle des accès",async()=>{
  const path=await mkdtemp(join(tmpdir(),"boite-fictive-"));
  let db=new PGlite(path);
  try{
    await initializeFixture(db);
    const ctx=session(), other=session("autre");
    other.box.companies=[{...a,id:"C"},{...b,id:"D"}];
    other.access.allowed=["C","D"];
    await bindFixture(db,ctx);
    await bindFixture(db,other);
    await expect(bindFixture(db,{...session("tiers"),account:ctx.account})).rejects.toThrow();
    const [one,two,three,four]=await Promise.all([pdf(a,"FAC1"),pdf(b,"AP1",true),pdf(null,"X"),pdf(a,"FAC2")]);
    const messages:Record<string,Buffer[]>={m1:[one,two],m2:[three],m3:[four],m4:[one],m5:[Buffer.from("illisible")]};
    let interrupt=true,account=ctx.account,source="imports",trusted=true;
    const methods=new Set<string>();
    vi.stubGlobal("fetch",async(url:string,init:RequestInit)=>{
      methods.add(init.method!);
      const id=new URL(url).pathname.split("/").pop()!;
      if(id==="messages") return Response.json({messages:Object.keys(messages).map(id=>({id}))});
      if(interrupt && id==="m2")throw Error("Interruption fictive");
      return Response.json({id,labelIds:[source],payload:{parts:messages[id].map((bytes,i)=>({
        filename:i+".pdf",body:{size:bytes.length,data:bytes.toString("base64url")}
      }))}});
    });
    const reader={...mailbox("google","fiction"),identity:async()=>({provider:"google" as const,account}),
      evidence:async(id:string)=>({id,account,sender:ctx.contacts[0].sender,verified:trusted&&id!=="m3",
        fingerprint:hash(JSON.stringify(messages[id].map(f=>hash(f))))})};
    const run=()=>receive(db,()=>ctx,reader,folders,extract);
    await expect(run()).rejects.toThrow("Interruption fictive");
    expect((await pending(db,()=>ctx)).queues.map(q=>q.rows.map(r=>r.queue))).toEqual([["revue fournisseur"],["revue syndic"]]);
    await db.close();
    db=new PGlite(path);
    interrupt=false;
    const [plan,replay]=await Promise.all([run(),run()]);
    expect(plan).toEqual(replay);
    expect(plan.queues.map(q=>q.rows.map(r=>r.reference))).toEqual([["FAC1"],["AP1"]]);
    await expect(pending(db,()=>({...ctx,actor:"tiers"}))).rejects.toThrow("rattachée");
    await expect(pending(db,()=>({...ctx,contacts:[]}))).rejects.toThrow("rattachée");
    await expect(receive(db,()=>ctx,{...reader,evidence:async id=>({...await reader.evidence(id),fingerprint:"inconnu"})},folders,extract)).rejects.toThrow("concordante");
    expect(plan.central.map(c=>c.reason).sort()).toEqual(["destinataire à vérifier","expéditeur à vérifier","lecture à vérifier"]);
    expect(plan.queues.flatMap(q=>q.rows)).toHaveLength(2);
    expect((await db.query("SELECT digest FROM mg_reception.receipt")).rows).toHaveLength(5);
    expect((await db.query("SELECT digest FROM mg_reception.origin")).rows).toHaveLength(6);
    const {rows}=await db.query<{bytes:Uint8Array;digest:string}>("SELECT bytes,digest FROM mg_reception.receipt");
    expect(rows.every(r=>hash(Buffer.from(r.bytes))===r.digest)).toBe(true);
    expect((await pending(db,()=>other)).queues.flatMap(q=>q.rows)).toHaveLength(0);
    expect((await pending(db,()=>other)).central).toEqual([]);
    await expect(receive(db,()=>other,reader,folders,extract)).rejects.toThrow("Compte");
    ctx.access.allowed=["A"];
    await expect(pending(db,()=>ctx)).rejects.toThrow();
    ctx.access.allowed=["A","B"];
    account="autre";
    await expect(run()).rejects.toThrow("Compte");
    account=ctx.account;
    source="done";
    await expect(run()).rejects.toThrow("Remise");
    source="imports";
    messages.m1=[await pdf(a,"FAC3"),two];
    expect((await run()).central.filter(c=>c.reason==="message modifié")).toHaveLength(3);
    trusted=false;
    expect((await run()).queues.flatMap(q=>q.rows)).toHaveLength(0);
    expect([...methods]).toEqual(["GET"]);
  }finally{await db.close()}
});

it("garde les deux rangs du même PDF et reprend le message suivant sans doubler les reçus",async()=>{
  const path=await mkdtemp(join(tmpdir(),"occurrences-fictives-"));
  let db=new PGlite(path);
  try{
    await initializeFixture(db);
    const ctx=session();
    await bindFixture(db,ctx);
    const first=await pdf(a,"FAC-11"),next=await pdf(b,"AP-22",true);
    const messages:Record<string,Buffer[]>={premier:[first,first],suivant:[next]};
    let interrupt=true;
    vi.stubGlobal("fetch",async(url:string,init:RequestInit)=>{
      expect(init.method).toBe("GET");
      const id=new URL(url).pathname.split("/").pop()!;
      if(id==="messages")return Response.json({messages:[{id:"premier"},{id:"suivant"}]});
      if(id==="suivant" && interrupt) throw Error("arrêt au deuxième message");
      return Response.json({id,labelIds:[folders.drop],payload:{parts:messages[id].map((bytes,i)=>({
        filename:"copie-"+i+".pdf",body:{size:bytes.length,data:bytes.toString("base64url")}
      }))}});
    });
    const reader={...mailbox("google","fiction"),identity:async()=>({provider:ctx.provider,account:ctx.account}),
      evidence:async(id:string)=>({id,account:ctx.account,sender:ctx.contacts[0].sender,verified:true,
        fingerprint:hash(JSON.stringify(messages[id].map(f=>hash(f))))})};
    const run=()=>receive(db,()=>ctx,reader,folders,extract);
    await expect(reader.read("premier",folders)).rejects.toThrow();
    await expect(run()).rejects.toThrow("arrêt au deuxième message");
    expect((await db.query("SELECT digest FROM mg_reception.receipt")).rows).toHaveLength(1);
    expect((await db.query("SELECT last_complete FROM mg_reception.source_box")).rows).toEqual([{last_complete:null}]);
    await db.close();
    db=new PGlite(path);
    interrupt=false;
    const plan=await run();
    expect(await run()).toEqual(plan);
    expect(plan.queues.map(q=>q.rows.map(r=>r.reference))).toEqual([["FAC-11"],["AP-22"]]);
    expect((await db.query("SELECT digest FROM mg_reception.receipt")).rows).toHaveLength(2);
    expect((await db.query("SELECT position_no,repeated FROM mg_reception.origin ORDER BY repeated,position_no")).rows)
      .toEqual([{position_no:1,repeated:false},{position_no:1,repeated:true},{position_no:2,repeated:true}]);
    expect((await db.query("SELECT digest FROM mg_reception.assignment")).rows).toHaveLength(0);
  }finally{await db.close()}
});
