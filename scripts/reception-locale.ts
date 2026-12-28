// Adaptateur exclusivement local. Le lecteur ne propose ni envoi ni classement.
// La source et la session sont fournies par le banc, jamais par les pièces.
import { readFileSync } from "node:fs";
import type { PGlite } from "@electric-sql/pglite";
import { z } from "zod";
import {reconcile} from "../src/lib/reception-controls";
import { hash } from "../src/lib/cloud-drive/providers";
import type { mailbox, Service, Folders } from "../src/lib/mail-provider";
import { commandFor, partsSchema } from "../src/lib/mail-receipt";
import { collectionPreview, type Incoming } from "../src/lib/supplier-collection-preview";
import type { RecoveryItem } from "../src/lib/supplier-recovery-plan";
type Params = Parameters<typeof collectionPreview>;
type Session = {
  box: Params[0]; access: Params[1]; provider: Service; account: string;
  drop: string; actor: string; known: RecoveryItem[];
  contacts: { sender: string; issuer: string }[];
};
type Reader = Pick<ReturnType<typeof mailbox>,"list"|"read"> & {
  identity():Promise<{provider:Service; account:string}>;
  // Attestation indépendante de la pièce et du champ From, simulée hors réseau.
  evidence(id:string):Promise<{account:string;id:string;fingerprint:string;
    sender:string;verified:boolean}>;
};
type Parsed = {recipients: Incoming["recipients"];item:Omit<Incoming["item"],"sha256"|"settlement">};
type SessionOf = () => Session;
const fields=z.object({
  recipients:z.array(z.object({name:z.string(),siren:z.string()})),
  item:z.object({
    kind:z.enum(["invoice","call","statement","credit","unknown"]),
    issuer:z.string().trim().min(1).nullable(),reference:z.string().trim().min(1).nullable(),
    date:z.string().date().nullable(),cents:z.number().int().safe().nullable(),
    currency:z.string().regex(/^[A-Z]{3}$/),lot:z.string().trim().min(1).optional(),
    period:z.string().trim().min(1).optional(),building:z.string().trim().min(1).optional()
  }).strict()
}).strict();

export async function initializeFixture(db:PGlite) {
  await db.exec(`CREATE TABLE "User"(id text PRIMARY KEY,"isActive" boolean DEFAULT true);
    CREATE TABLE "Society"(id text PRIMARY KEY,name text,"ownerId" text,"isActive" boolean DEFAULT true);`);
  await db.exec(readFileSync("ops/reception/001.sql","utf8"));
}
function check(s:Session) {
  collectionPreview(s.box,s.access,[],s.known);
  if(!s.actor.trim() || !s.account.trim() || !s.drop.trim() ||
    !["google","microsoft"].includes(s.provider) || s.box.client!==s.access.client ||
    s.box.mailbox!==s.access.mailbox) throw Error("Session non confirmée");
  return [s.box.client,s.box.mailbox,s.provider,s.account,s.drop,JSON.stringify(s.box.companies),s.actor,JSON.stringify(s.contacts)];
}
// Préconfiguration explicite, jamais invoquée par la relève.
export async function bindFixture(db:PGlite,s:Session) {
  await db.query('INSERT INTO "User"(id) VALUES($1) ON CONFLICT DO NOTHING',[s.actor]);
  for(const c of s.box.companies) await db.query('INSERT INTO "Society"(id,name,"ownerId") VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',[c.id,c.name,s.actor]);
  await db.query("INSERT INTO mg_reception.source_box VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8::jsonb,true)",check(s));
}
async function bound(db:Pick<PGlite,"query">,s:Session) {
  const match=await db.query(`SELECT 1 FROM mg_reception.source_box WHERE enabled AND client=$1 AND box=$2
    AND provider=$3 AND account=$4 AND folder=$5 AND companies=$6::jsonb AND actor=$7 AND contacts=$8::jsonb FOR UPDATE`,check(s));
  if(!match.rows.length) throw Error("Boîte non rattachée");
  const checked=await db.query(`SELECT s.id FROM "Society" s JOIN "User" u ON u.id=s."ownerId"
    WHERE u.id=$1 AND u."isActive" AND s."isActive" AND EXISTS(
      SELECT 1 FROM jsonb_array_elements($2::jsonb) c WHERE c->>'id'=s.id AND c->>'name'=s.name)
    ORDER BY s.id FOR SHARE OF s,u`,[s.actor,JSON.stringify(s.box.companies)]);
  if(checked.rows.length!==s.box.companies.length) throw Error("Périmètre modifié");
}
function current(session:SessionOf,s:Session) {
  if(JSON.stringify(session())!==JSON.stringify(s)) throw Error("Session modifiée");
}
async function refresh(tx:Pick<PGlite,"query">,s:Session,only?:string){
  const scope=[s.box.client,s.box.mailbox];
  const {rows}=await tx.query<{digest:string;doc:Omit<Incoming,"id">|null}>(
    "SELECT digest,doc FROM mg_reception.receipt WHERE client=$1 AND box=$2 AND ($3::text IS NULL OR digest=$3)",
    [...scope,only??null]);
  for(const {digest,doc} of rows){
    const check=reconcile(digest,doc,s.box.companies,s.known);
    await tx.query(`UPDATE mg_reception.receipt SET controls=controls||jsonb_build_array(
        jsonb_build_object('result',$4::jsonb,'at',now()))
      WHERE client=$1 AND box=$2 AND digest=$3 AND (controls->-1->'result') IS DISTINCT FROM $4::jsonb`,
      [...scope,digest,JSON.stringify(check)]);
  }
}
export async function receive(db:PGlite,session:SessionOf,r:Reader,folders:Folders,
  extract:(bytes:Buffer)=>Promise<Parsed|null>) {
  const s=structuredClone(session());
  await bound(db,s);
  const scope=[s.box.client,s.box.mailbox];
  async function identity(){
    const profile=await r.identity();
    if(profile.provider!==s.provider || profile.account!==s.account ||
       folders.drop!==s.drop) throw Error("Compte ou source non confirmé");
    current(session,s);
  }
  await identity();
  await db.transaction(async tx=>{await bound(tx,s);await refresh(tx,s);current(session,s)});
  for(const id of await r.list(folders)){
    await identity();
    const {files,place,fingerprint}=await r.read(id,folders,"receipt-occurrences");
    const proof=await r.evidence(id);
    if(place!==s.drop || proof.account!==s.account || proof.id!==id ||
       fingerprint!==proof.fingerprint || !files.length ||
       files.some(f=>!f.bytes.length || hash(f.bytes)!==f.hash) ||
       fingerprint!==hash(JSON.stringify(files.map(f=>f.hash)))) throw Error("Remise non concordante");
    const parts=partsSchema.parse(files.map(f=>({name:f.name,hash:f.hash,path:f.hash,
      size:f.bytes.length,invoiceId:null,result:"OPEN",kind:"review"})));
    if(commandFor(parts,true)!=="KEEP") throw Error("Conservation requise");
    const originals=new Map(files.map(f=>[f.hash,f]));
    const docs=new Map<string,Parsed|null>();
    for(const [digest,file] of originals){
      try {docs.set(digest,fields.parse(await extract(Buffer.from(file.bytes))))}
      catch {docs.set(digest,null)}
    }
    await identity();
    await db.transaction(async tx=>{
      await bound(tx,s);
      for(const f of originals.values()){
        await tx.query(`INSERT INTO mg_reception.receipt(client,box,digest,bytes,doc) VALUES($1,$2,$3,$4,$5::jsonb)
          ON CONFLICT DO NOTHING`,[...scope,f.hash,f.bytes,JSON.stringify(docs.get(f.hash))]);
        await refresh(tx,s,f.hash);
      }
      for(const [i,f] of files.entries()){
        const repeated=files.some((other,j)=>i!==j && other.hash===f.hash);
        await tx.query(`INSERT INTO mg_reception.origin(client,box,digest,message,stamp,sender,verified,actor,position_no,repeated)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT DO NOTHING`,
          [...scope,f.hash,hash(s.provider+":"+id),fingerprint,proof.sender,proof.verified===true,s.actor,i+1,repeated]);
      }
      current(session,s);
    });
  }
  current(session,s);
  await identity();
  await db.transaction(async tx=>{
    await bound(tx,s);
    await tx.query("UPDATE mg_reception.source_box SET last_complete=now() WHERE client=$1 AND box=$2 AND enabled",scope);
    current(session,s);
  });
  return pending(db,session);
}
export async function pending(db:PGlite,session:SessionOf) {
  const s=structuredClone(session());
  await bound(db,s);
  const scope=[s.box.client,s.box.mailbox];
  const {rows}=await db.query<{digest:string;doc:Parsed|null;sender:string;verified:boolean;changed:boolean}>(`
    SELECT r.digest,r.doc,o.sender,o.verified,EXISTS(
      SELECT 1 FROM mg_reception.origin p WHERE p.client=o.client AND p.box=o.box
        AND p.message=o.message AND p.stamp<>o.stamp) AS changed
    FROM mg_reception.receipt r JOIN mg_reception.origin o USING(client,box,digest)
    WHERE r.client=$1 AND r.box=$2 ORDER BY r.digest`,scope);
  const reasons=new Map<string,string>();
  const files=new Map<string,Incoming>();
  for(const {digest,doc,sender,verified,changed} of rows){
    if(!doc) {reasons.set(digest,"lecture à vérifier"); continue}
    if(changed) reasons.set(digest,"message modifié");
    else if(!verified || !sender.trim() || !s.contacts.some(c=>c.sender===sender && c.issuer===doc.item.issuer))
      reasons.set(digest,"expéditeur à vérifier");
    else if(s.known.some(k=>k.id===digest)) reasons.set(digest,"identifiant connu");
    files.set(digest,{id:digest,recipients:doc.recipients,item:{...doc.item,sha256:digest,settlement:"unknown"}});
  }
  const plan=collectionPreview(s.box,s.access,[...files.values()].filter(f=>!reasons.has(f.id)),s.known);
  for(const id of plan.review) reasons.set(id,"destinataire à vérifier");
  current(session,s);
  await bound(db,s);
  current(session,s);
  const queues=plan.queues.map(q=>({society:q.society,rows:q.rows.map(row=>{
    const item=files.get(row.id)!.item;
    return {...row,kind:item.kind,issuer:item.issuer,reference:item.reference,date:item.date,
      cents:item.cents,currency:item.currency};
  })}));
  return {central:[...reasons].map(([id,reason])=>({id,reason})),queues};
}
