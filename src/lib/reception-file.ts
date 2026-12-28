import {z} from "zod";
import {hash} from "./cloud-drive/providers";
import {collectionPreview,type Incoming} from "./supplier-collection-preview";

// Le contexte est résolu côté serveur. Les trois opérations exigent une transaction.
export type ReadSql = <T>(sql:TemplateStringsArray,...values:string[])=>Promise<T[]>;
type Company={id:string;name:string;siren:string};
type Box={box:string;companies:Company[];contacts:{sender:string;issuer:string}[];enabled:boolean;last:string|null};
type Receipt={position_no:number;repeated:boolean;digest:string;doc:Omit<Incoming,"id">|null;verified:boolean;sender:string;
  changed:boolean;message:string;stamp:string;seen:string;society:string|null;
  reason:string|null;actor:string|null;decided:string|null};
export type Context={user:string;active:string};
export type Decision={digest:string;revision:string;society:string;reason:string};
const companies=z.array(z.object({id:z.string().min(1),name:z.string().min(1),siren:z.string().regex(/^\d{9}$/)})).min(1);
export async function reviewFile(q:ReadSql,{user,active}:Context,decision?:Decision){
  if(!user || !active) return null;
  const [box]=await q<Box>`SELECT box,companies,contacts,enabled,last_complete::text AS last
    FROM mg_reception.source_box WHERE client=${user} AND actor=${user} FOR UPDATE`;
  if(!box) return null;
  const scoped=companies.parse(box.companies);
  if(!scoped.some(c=>c.id===active)) return null;
  const members=await q<{id:string;name:string}>`SELECT s.id,s.name FROM public."Society" s
    JOIN public."User" u ON u.id=s."ownerId" WHERE u.id=${user} AND u."isActive" AND s."isActive"
    AND s.id IN (SELECT x->>'id' FROM jsonb_array_elements(${JSON.stringify(scoped)}::jsonb) x)
    ORDER BY s.id FOR SHARE OF s,u`;
  if(members.length!==scoped.length || scoped.some(c=>!members.some(m=>m.id===c.id && m.name===c.name))) return null;
  const rows=await q<Receipt>`SELECT r.digest,r.doc,o.position_no,o.repeated,o.sender,o.verified,o.message,o.stamp,o.seen::text AS seen,
    EXISTS(SELECT 1 FROM mg_reception.origin p WHERE p.client=o.client AND p.box=o.box
       AND p.message=o.message AND p.stamp<>o.stamp) AS changed,
    a.society,a.actor,a.reason,a.decided::text AS decided
    FROM mg_reception.receipt r JOIN mg_reception.origin o USING(client,box,digest)
    LEFT JOIN mg_reception.assignment a USING(client,box,digest)
    WHERE r.client=${user} AND r.box=${box.box} ORDER BY r.digest,o.message,o.stamp,o.sender,o.verified,o.position_no`;
  const byId=new Map<string,Receipt[]>(),files:Incoming[]=[];
  for(const row of rows){
    if(!byId.has(row.digest)) byId.set(row.digest,[]);
    byId.get(row.digest)!.push(row);
  }
  for(const [id,[r]] of byId) if(r.doc)files.push({id,recipients:r.doc.recipients,
    item:{...r.doc.item,settlement:"unknown",sha256:id}});
  const plan=collectionPreview({client:user,mailbox:box.box,enabled:true,companies:scoped},
    {client:user,mailbox:box.box,canReview:true,allowed:members.map(m=>m.id)},files,[]);
  const suggestions=new Map(plan.queues.flatMap(g=>g.rows.map(r=>[r.id,{society:g.society,flags:r.flags}] as const)));
  const refKey=(value?:string|null)=>value?.normalize("NFKC").toUpperCase().replace(/[^\p{L}\p{N}]/gu,"")??"";
  const items=Array.from(byId,([digest,origins])=>{
    const r=origins[0],item=r.doc?.item, hint=suggestions.get(digest);
    const reason=origins.some(o=>o.changed)?"Versions contradictoires":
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
    return {digest,revision:hash(JSON.stringify([origins,scoped])),reference:item?.reference,
      issuer:item?.issuer,kind:item?.kind,cents:item?.cents,currency:item?.currency,date:item?.date,
      occurrences:origins.filter(o=>o.repeated).map(o=>o.position_no),
      count:origins.length,reason,suggested:hint?.society??null,assigned:r.society,
      actor:r.actor,decided:r.decided,note:r.reason};
  });
  if(decision){
    const row=items.find(r=>r.digest===decision.digest);
    const note=decision.reason.trim();
    if(!box.enabled || !row || row.assigned || row.reason || row.revision!==decision.revision ||
        !members.some(m=>m.id===decision.society) || (row.suggested && row.suggested!==decision.society) ||
        note.length<5 || note.length>240)throw Error("Attribution indisponible");
    const result=await q<{digest:string}>`INSERT INTO mg_reception.assignment(client,box,digest,society,actor,reason)
      VALUES(${user},${box.box},${row.digest},${decision.society},${user},${note})
      ON CONFLICT DO NOTHING RETURNING digest`;
    if(result.length!==1)throw Error("Déjà attribuée");
  }
  return {enabled:box.enabled,last:box.last,companies:members,items};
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
