import {planRecovery,type RecoveryItem} from "./supplier-recovery-plan";
import type {Incoming} from "./supplier-collection-preview";
type Company={id:string;name:string;siren:string};
export type Check={links:RecoveryItem[];flags:string[];exact:boolean};
const norm=(s:string)=>s.normalize("NFC").toUpperCase().replace(/\s+/g," ").trim();
export function reconcile(digest:string,doc:Omit<Incoming,"id">|null,companies:Company[],known:readonly RecoveryItem[]):Check {
  const match=doc?.recipients.length===1?companies.find(c=>c.siren===doc.recipients[0].siren &&
    norm(c.name)===norm(doc.recipients[0].name)):undefined;
  const links:RecoveryItem[]=[],flags=new Set<string>();
  for(const company of companies){
    const inventory=known.filter(k=>k.society===company.id);
    const id=company.id;
    const linked=new Set<string>();
    for(const entry of inventory)if(entry.sha256?.toLowerCase()===digest || entry.id===digest)linked.add(entry.id);
    if(doc && (!match || match.id===id) && !inventory.some(k=>k.id===digest)){
      const [row]=planRecovery(id,[...inventory,{...doc.item,id:digest,society:id,billedTo:id,sha256:digest,
        source:"candidate",settlement:"unknown"}]);
      for(const link of row.links)linked.add(link.id);
    }
    for(const k of inventory)if(linked.has(k.id)){
      flags.add("rapprochement documentaire requis");
      if(k.source==="syndic")flags.add("déjà signalé au syndic");
      if(k.settlement!=="unknown")flags.add("contrôle bancaire requis");
      if(k.settlement==="partial")flags.add("règlement partiel");
      links.push(k);
    }
  }
  links.sort((a,b)=>a.society.localeCompare(b.society)||a.id.localeCompare(b.id));
  const k=links[0],item=doc?.item;
  const exact=!!(links.length===1 && match && item && k.society===match.id && k.billedTo===match.id &&
    k.sha256?.toLowerCase()===digest && k.settlement==="recorded" &&
    ((k.source==="syndic" && item.kind==="call")||(k.source==="supplier" && item.kind==="invoice")) &&
    k.kind===item.kind && k.cents===item.cents && k.currency===item.currency &&
    k.date===item.date && k.reference===item.reference && k.issuer===item.issuer &&
    (item.kind!=="call" || (k.lot===item.lot && k.period===item.period && k.building===item.building)));
  return {links,flags:[...flags].sort(),exact};
}
