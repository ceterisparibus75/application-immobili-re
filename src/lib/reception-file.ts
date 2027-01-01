import { recipientWarnings } from "./supplier-workbench";
import {z} from "zod";
import {reconcile,type Check} from "./reception-controls";
import {hash} from "./cloud-drive/providers";
import {collectionPreview,type Incoming} from "./supplier-collection-preview";

// Le contexte est résolu côté serveur. Les trois opérations exigent une transaction.
export type ReadSql = <T>(sql:TemplateStringsArray,...values:string[])=>Promise<T[]>;
type Company={id:string;name:string;siren:string};
type Box={box:string;companies:Company[];contacts:{sender:string;issuer:string}[];enabled:boolean;last:string|null};
type Receipt={controls:{result:Check;at:string}[];position_no:number;repeated:boolean;digest:string;doc:Omit<Incoming,"id">|null;verified:boolean;sender:string;
  changed:boolean;message:string;stamp:string;seen:string;society:string|null;
  reason:string|null;actor:string|null;decided:string|null};
export type Context={user:string;active:string};
export type Decision={mode?:string;proof?:string;digest:string;revision:string;society:string;reason:string};
const companies=z.array(z.object({id:z.string().min(1),name:z.string().min(1),siren:z.string().regex(/^\d{9}$/)})).min(1);
export async function reviewFile(q:ReadSql,{user,active}:Context,decision?:Decision){
  if(!user || !active) return null;
  const restricted=process.env.NODE_ENV==="production" || process.env.MG_INBOX_RESTRICTED==="1";
  if(restricted && decision)throw Error("Consultation seule");
  if(!restricted)await q`SELECT box FROM mg_reception.source_box WHERE client=${user} AND actor=${user} FOR UPDATE`;
  const [box]=await q<Box>`SELECT box,companies,contacts,enabled,last_complete::text AS last
    FROM mg_reception.source_box WHERE client=${user} AND actor=${user}`;
  if(!box) return null;
  const scoped=companies.parse(box.companies);
  if(!scoped.some(c=>c.id===active)) return null;
  const members=restricted?
    await q<{id:string;name:string}>`SELECT id,name FROM mg_reception.members(${user},${box.box})`:
    await q<{id:string;name:string}>`SELECT s.id,s.name FROM public."Society" s
    JOIN public."User" u ON u.id=s."ownerId" WHERE u.id=${user} AND u."isActive" AND s."isActive"
    AND s.id IN (SELECT x->>'id' FROM jsonb_array_elements(${JSON.stringify(scoped)}::jsonb) x)
    ORDER BY s.id FOR SHARE OF s,u`;
  if(members.length!==scoped.length || scoped.some(c=>!members.some(m=>m.id===c.id && m.name===c.name))) return null;
  const rows=await q<Receipt>`SELECT r.digest,r.doc,r.controls,o.position_no,o.repeated,o.sender,o.verified,o.message,o.stamp,o.seen::text AS seen,
    EXISTS(SELECT 1 FROM mg_reception.origin p WHERE p.client=o.client AND p.box=o.box
       AND p.message=o.message AND p.stamp<>o.stamp) AS changed,
    a.society,a.actor,a.reason,a.decided::text AS decided
    FROM mg_reception.receipt r JOIN mg_reception.origin o USING(client,box,digest)
    LEFT JOIN mg_reception.assignment a USING(client,box,digest)
    WHERE r.client=${user} AND r.box=${box.box} ORDER BY r.digest,o.message,o.stamp,o.sender,o.verified,o.position_no`;
  const filings=await q<{digest:string;revision:string;proof:string;decided:string}>`SELECT digest,revision,proof,decided::text AS decided
    FROM mg_reception.filing WHERE client=${user} AND box=${box.box} ORDER BY decided`;
  const byId=new Map<string,Receipt[]>(),files:Incoming[]=[];
  for(const row of rows){
    if(!byId.has(row.digest)) byId.set(row.digest,[]);
    byId.get(row.digest)!.push(row);
  }
  for(const [id,[r]] of byId) if(r.doc)files.push({id,recipients:r.doc.recipients,
    item:{...r.doc.item,settlement:"unknown",sha256:id}});
  const inventory=new Map<string,Check["links"][number]>();
  for(const [,[r]] of byId) for(const entry of r.controls.at(-1)?.result.links??[]){
    if(!members.some(m=>m.id===entry.society))return null;
    inventory.set(JSON.stringify([entry.society,entry.id]),entry);
  }
  const known=[...inventory.values()];
  const plan=collectionPreview({client:user,mailbox:box.box,enabled:true,companies:scoped},
    {client:user,mailbox:box.box,canReview:true,allowed:members.map(m=>m.id)},files.filter(f=>!known.some(k=>k.id===f.id)),known);
  // Legacy recipient metadata does not distinguish an inferred number from a buyer block.
  const warnings=recipientWarnings({client:user,mailbox:box.box,enabled:true,companies:scoped},
    {client:user,mailbox:box.box,canReview:true,allowed:members.map(m=>m.id)},
    files.filter(f=>!known.some(k=>k.id===f.id)).map(f=>({
      client:user,mailbox:box.box,id:f.id,item:f.item,role:"primary",
      blocks:f.recipients.map(r=>({medium:"pdf",origin:"inferred",name:r.name,number:r.siren}))
    })),known);
  const suggestions=new Map(plan.queues.flatMap(g=>g.rows.map(r=>[r.id,{society:g.society,flags:r.flags.filter(x=>!["rapprochement documentaire requis","contrôle bancaire requis"].includes(x) || r.links.some(l=>l.source==="candidate"))}] as const)));
  const refKey=(value?:string|null)=>value?.normalize("NFKC").toUpperCase().replace(/[^\p{L}\p{N}]/gu,"")??"";
  const items=Array.from(byId,([digest,origins])=>{
    const r=origins[0],item=r.doc?.item, hint=suggestions.get(digest);
    const issue=origins.some(o=>o.changed)?"Versions contradictoires":
      !item?"Document illisible":origins.some(o=>!o.verified || !o.sender.trim() ||
        !box.contacts.some(c=>c.sender===o.sender && c.issuer===item.issuer))?"Expéditeur à vérifier":
      files.some(other=>other.id!==digest && refKey(item.issuer) && refKey(item.reference) &&
        refKey(item.issuer)===refKey(other.item.issuer) && refKey(item.reference)===refKey(other.item.reference))?
        "Référence déjà reçue, vérifier le doublon":
      hint?.flags.length?hint.flags.join(", "):
      !item.reference || !item.issuer || !item.date || !item.cents || item.cents<0 || item.currency!=="EUR" ||
      !["call","invoice"].includes(item.kind)?"Pièce incomplète":
      !hint && r.doc?.recipients.length?"Destinataire contradictoire":
      !hint && item.kind==="call" && (!item.lot || !item.building || !item.period)?"Appel incomplet":null;
    const latest=r.controls.at(-1)?.result;
    const checked=reconcile(digest,r.doc,scoped,known);
    const previous=r.controls.flatMap(h=>h.result.links);
    const revision=hash(JSON.stringify([origins,scoped,checked,issue]));
    const filing=issue?undefined:filings.find(f=>f.digest===digest && f.revision===revision);
    const link=checked.links[0];
    const canFile=!!(!issue && !filing && latest?.exact && checked.exact &&
      (!r.society || r.society===link.society) &&
      previous.every(k=>k.id===link.id && k.society===link.society && k.source===link.source));
    const hold=!latest?"Contrôle manquant":checked.flags.length?checked.flags.join(", "):
      previous.length?"Rapprochement antérieur à justifier":null;
    const reason=[issue,hold].filter(Boolean).join(" · ")||null;
    return {digest,revision,recipientWarning:warnings.get(digest)??"Vérifier la provenance du destinataire",canFile,target:canFile?link.id:null,filing,reason,reference:item?.reference,
      issuer:item?.issuer,kind:item?.kind,cents:item?.cents,currency:item?.currency,date:item?.date,
      occurrences:origins.filter(o=>o.repeated).map(o=>o.position_no),
      count:origins.length,suggested:hint?.society??null,assigned:r.society,
      actor:r.actor,decided:r.decided,note:r.reason};
  });
  if(decision){
    const row=items.find(r=>r.digest===decision.digest);
    const note=decision.reason.trim();
    if(!box.enabled || !row || row.filing || row.revision!==decision.revision || note.length<5 || note.length>240)
      throw Error("Décision indisponible");
    if(decision.mode==="file"){
      const proof=decision.proof?.trim()??"";
      if(!row.canFile || !row.target || proof.length<5 || proof.length>160 || proof===note)
        throw Error("Rapprochement incomplet");
      const filed=await q<{digest:string}>`INSERT INTO mg_reception.filing(client,box,digest,revision,actor,target,proof,reason)
        VALUES(${user},${box.box},${row.digest},${row.revision},${user},${row.target},${proof},${note})
        ON CONFLICT DO NOTHING RETURNING digest`;
      if(filed.length!==1)throw Error("Classement indisponible");
      return {readOnly:restricted,enabled:box.enabled,last:box.last,companies:members,items};
    }
    if(decision.mode || row.assigned || row.reason ||
        !members.some(m=>m.id===decision.society) || (row.suggested && row.suggested!==decision.society) ||
        note.length<5 || note.length>240)throw Error("Attribution indisponible");
    const result=await q<{digest:string}>`INSERT INTO mg_reception.assignment(client,box,digest,society,actor,reason)
      VALUES(${user},${box.box},${row.digest},${decision.society},${user},${note})
      ON CONFLICT DO NOTHING RETURNING digest`;
    if(result.length!==1)throw Error("Déjà attribuée");
  }
  return {readOnly:restricted,enabled:box.enabled,last:box.last,companies:members,items};
}
export type Queue=NonNullable<Awaited<ReturnType<typeof reviewFile>>>;
export async function readOriginal(q:ReadSql,ctx:Context,digest:string){
  const view=await reviewFile(q,ctx);
  if(!view?.items.some(r=>r.digest===digest))return null;
  const [file]=await q<{bytes:Uint8Array}>`SELECT bytes FROM mg_reception.receipt
    WHERE client=${ctx.user} AND digest=${digest}`;
  if(!file || hash(Buffer.from(file.bytes))!==digest)return null;
  return new Uint8Array(file.bytes);
}
