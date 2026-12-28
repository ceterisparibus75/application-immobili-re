// Adaptateur exclusivement local. Le lecteur ne propose ni envoi ni classement.
// La source et la session sont fournies par le banc, jamais par les pièces.
import type { PGlite } from "@electric-sql/pglite";
import { z } from "zod";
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
  await db.exec(`
    CREATE TABLE source_box(client text NOT NULL,box text NOT NULL,provider text NOT NULL,
      account text NOT NULL,folder text NOT NULL,companies jsonb NOT NULL,actor text NOT NULL,contacts jsonb NOT NULL,
      PRIMARY KEY(client,box), UNIQUE(provider,account));
    CREATE TABLE receipt(client text,box text,digest text,bytes bytea NOT NULL,
      doc jsonb,PRIMARY KEY(client,box,digest),
      FOREIGN KEY(client,box) REFERENCES source_box(client,box));
    CREATE TABLE origin(client text,box text,digest text,message text,stamp text,
      sender text NOT NULL,verified boolean NOT NULL,actor text NOT NULL,
      seen timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY(client,box,digest,message,stamp,sender,verified),
      FOREIGN KEY(client,box,digest) REFERENCES receipt(client,box,digest));
  `);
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
  await db.query("INSERT INTO source_box VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8::jsonb)",check(s));
}
async function bound(db:Pick<PGlite,"query">,s:Session) {
  const match=await db.query(`SELECT 1 FROM source_box WHERE client=$1 AND box=$2
    AND provider=$3 AND account=$4 AND folder=$5 AND companies=$6::jsonb AND actor=$7 AND contacts=$8::jsonb`,check(s));
  if(!match.rows.length) throw Error("Boîte non rattachée");
}
function current(session:SessionOf,s:Session) {
  if(JSON.stringify(session())!==JSON.stringify(s)) throw Error("Session modifiée");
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
  for(const id of await r.list(folders)){
    await identity();
    const {files,place,fingerprint}=await r.read(id,folders);
    const proof=await r.evidence(id);
    if(place!==s.drop || proof.account!==s.account || proof.id!==id ||
       fingerprint!==proof.fingerprint || !files.length ||
       files.some(f=>!f.bytes.length || hash(f.bytes)!==f.hash) ||
       fingerprint!==hash(JSON.stringify(files.map(f=>f.hash)))) throw Error("Remise non concordante");
    const parts=partsSchema.parse(files.map(f=>({name:f.name,hash:f.hash,path:f.hash,
      size:f.bytes.length,invoiceId:null,result:"OPEN",kind:"review"})));
    if(commandFor(parts,true)!=="KEEP") throw Error("Conservation requise");
    const docs=await Promise.all(files.map(async f=>{
      try {return fields.parse(await extract(Buffer.from(f.bytes)))} catch {return null}
    }));
    await identity();
    await db.transaction(async tx=>{
      await bound(tx,s);
      for(const [i,f] of files.entries()){
        await tx.query(`INSERT INTO receipt VALUES($1,$2,$3,$4,$5::jsonb)
          ON CONFLICT DO NOTHING`,[...scope,f.hash,f.bytes,JSON.stringify(docs[i])]);
        await tx.query(`INSERT INTO origin(client,box,digest,message,stamp,sender,verified,actor)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING`,
          [...scope,f.hash,hash(s.provider+":"+id),fingerprint,proof.sender,proof.verified===true,s.actor]);
      }
      current(session,s);
    });
  }
  current(session,s);
  return pending(db,session);
}
export async function pending(db:PGlite,session:SessionOf) {
  const s=structuredClone(session());
  await bound(db,s);
  const scope=[s.box.client,s.box.mailbox];
  const {rows}=await db.query<{digest:string;doc:Parsed|null;sender:string;verified:boolean;changed:boolean}>(`
    SELECT r.digest,r.doc,o.sender,o.verified,EXISTS(
      SELECT 1 FROM origin p WHERE p.client=o.client AND p.box=o.box
        AND p.message=o.message AND p.stamp<>o.stamp) AS changed
    FROM receipt r JOIN origin o USING(client,box,digest)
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
