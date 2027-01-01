import { createHash } from "node:crypto";
import { planRecovery, type RecoveryItem } from "./supplier-recovery-plan";

type Scope = {client: string; society: string; canReview: boolean};
type BatchInput = {
  client: string; cutoff: string; limit: number;
  inventory: readonly RecoveryItem[];
  arrivals: readonly {id:string; received:string; separate:boolean}[];
  previous?: {client:string; society:string; entries:readonly {id:string; fingerprint:string}[]};
};
const timestamp = (s:string) => typeof s === "string" && Number.isFinite(Date.parse(s)) && new Date(s).toISOString() === s;
const clean = (s:string) => typeof s === "string" && s.trim() === s && !!s;
const compare = (a:string,b:string) => a < b ? -1 : a > b ? 1 : 0;
const digest = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");

// Serveur uniquement. L'inventaire doit couvrir aussi les dossiers déjà traités.
// Les groupes sont des unités de revue, jamais des propositions de fusion.
export function recoveryBatches(scope: Scope, input: BatchInput) {
  if (scope.canReview !== true || !clean(scope.client) || scope.client !== input.client ||
      (input.previous && (input.previous.client !== scope.client || input.previous.society !== scope.society)) ||
      !clean(scope.society) || !timestamp(input.cutoff) || !Number.isSafeInteger(input.limit) ||
      input.limit < 1 || input.inventory.some(r=>!clean(r.id) || r.society !== scope.society))
    throw Error("Périmètre ou paramètres à vérifier");
  const rows = planRecovery(scope.society,input.inventory);
  const items = new Map(input.inventory.map(x=>[x.id,x]));
  const arrivals = new Map(input.arrivals.map(x=>[x.id,x]));
  const previous = new Map((input.previous?.entries ?? []).map(x=>[x.id,x.fingerprint]));
  if (arrivals.size !== rows.length || arrivals.size !== input.arrivals.length ||
      rows.some(x=>!arrivals.has(x.id)) ||
      input.arrivals.some(x=>!timestamp(x.received) || typeof x.separate !== "boolean") ||
      previous.size !== (input.previous?.entries.length ?? 0) ||
      [...previous].some(([id,fp])=>!clean(id)||!/^[a-f0-9]{64}$/.test(fp)))
    throw Error("Inventaire ou historique incohérent");

  const edges = new Map<string, Set<string>>();
  function connect(a:string,b:string) {
    const next=edges.get(a) ?? new Set<string>();
    next.add(b); edges.set(a,next);
  }
  for(const row of rows)for(const link of row.links){
    connect(row.id,link.id);connect(link.id,row.id);
  }
  const byId = new Map(rows.map(r=>[r.id,r]));
  const visited = new Set<string>();
  const groups = [];
  for (const root of rows) {
    if (visited.has(root.id)) continue;
    const stack=[root.id], related:string[]=[];
    while(stack.length){
      const id=stack.pop()!;
      if(visited.has(id))continue;
      visited.add(id); related.push(id);
      for(const next of edges.get(id) ?? []) if(!visited.has(next))stack.push(next);
    }
    related.sort(compare);
    const ids=related.filter(id=>byId.has(id));
    const history=related.filter(id=>!byId.has(id));
    const flags=new Set(ids.flatMap(id=>byId.get(id)!.flags));
    const boundaries=new Set(ids.map(id=>{
      const a=arrivals.get(id)!;
      return a.separate?"séparé":a.received>input.cutoff?"nouveau":"historique";
    }));
    const lane=boundaries.size===1?[...boundaries][0]:"croisé";
    if(lane==="croisé")flags.add("Lien entre périmètres à examiner");
    if(history.some(id=>items.get(id)!.source==="rejection"))flags.add("Motif de rejet à lever");
    if(related.some(id=>items.get(id)!.settlement==="pending_order"))flags.add("Ordre en attente à contrôler");
    if(related.some(id=>items.get(id)!.settlement==="grouped"))flags.add("Détail du paiement groupé requis");
    const calls=related.map(id=>items.get(id)!).filter(x=>x.kind==="call");
    if(new Set(calls.map(x=>x.lot).filter(Boolean)).size>1)flags.add("Lots de copropriété distincts");
    if(ids.length>input.limit)flags.add("Groupe supérieur à la taille du lot");
    const fingerprint=digest([scope.client,scope.society,input.cutoff,related.map(id=>{
      const x=items.get(id)!;
      const a=arrivals.get(id);
      return [Object.entries(x).sort(([a],[b])=>compare(a,b)),a?.received,a?.separate];
    })]);
    const changed=ids.some(id=>previous.has(id)&&previous.get(id)!==fingerprint);
    if(changed)flags.add("Revue à reprendre");
    const priority=flags.has("Ordre en attente à contrôler")?0:changed?1:flags.size?2:3;
    groups.push({ids,history,lane,flags:[...flags].sort(compare),fingerprint,priority,
      oversized:ids.length>input.limit});
  }
  groups.sort((a,b)=>a.priority-b.priority||compare(a.ids[0],b.ids[0]));
  const batches:{lane:string;ids:string[];oversized:boolean}[]=[];
  for(const g of groups){
    let last=batches.at(-1);
    if(!last||last.lane!==g.lane||last.ids.length+g.ids.length>input.limit||last.oversized){
      last={lane:g.lane,ids:[],oversized:g.oversized};batches.push(last);
    }
    last.ids.push(...g.ids);
  }
  const missing=[...previous.keys()].filter(id=>!byId.has(id)).sort(compare);
  const entries=groups.flatMap(g=>g.ids.map(id=>({id,fingerprint:g.fingerprint})));
  return {groups,batches,missing,snapshot:{client:scope.client,society:scope.society,entries},total:rows.length};
}
