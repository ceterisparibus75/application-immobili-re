// @vitest-environment node
import {it, expect} from "vitest";
import { recoveryBatches } from "./supplier-recovery-batches";
import type { RecoveryItem } from "./supplier-recovery-plan";
const scope={client:"X",society:"A",canReview:true};
const cutoff="2026-12-30T00:00:00.000Z";
const row=(i:number,extra:Partial<RecoveryItem>={}):RecoveryItem=>({
 id:String(i),society:"A",billedTo:"A",kind:"invoice",issuer:"Test",reference:"FA"+i,
 date:"2026-10-10",cents:10000+i,currency:"EUR",sha256:i.toString(16).padStart(64,"0"),
 source:"candidate",settlement:"unknown",...extra
});
const data=(inventory:RecoveryItem[])=>({client:"X",cutoff,limit:10,inventory,
 arrivals:inventory.filter(x=>x.source==="candidate").map(x=>({id:x.id,received:cutoff,separate:false}))});
const run=(...items:RecoveryItem[])=>recoveryBatches(scope,data(items));
it("11 · refuser les inventaires incomplets et les historiques étrangers",()=>{
 const d=data([row(1)]);
 expect(()=>recoveryBatches(scope,{...d,arrivals:[]})).toThrow();
 expect(()=>recoveryBatches(scope,{...d,arrivals:[...d.arrivals,...d.arrivals]})).toThrow();
 expect(()=>recoveryBatches(scope,{...d,previous:{client:"Y",society:"A",entries:[]}})).toThrow();
 expect(()=>recoveryBatches({...scope,canReview:false},d)).toThrow();
 expect(()=>run(row(1,{society:"B"}))).toThrow();
});
it("12 · borner les arrivées à la milliseconde sans absorber les nouvelles",()=>{
 const d=data([row(1),row(2)]);d.arrivals[1].received="2026-12-30T00:00:00.001Z";
 expect(recoveryBatches(scope,d).batches.map(x=>x.lane)).toEqual(["historique","nouveau"]);
});
it("13 · repérer les liens entre les pièces séparées et l’historique",()=>{
 const d=data([row(1),row(2,{reference:"FA1"})]);d.arrivals[1].separate=true;
 expect(recoveryBatches(scope,d).batches).toEqual([{ids:["1","2"],lane:"croisé",oversized:false}]);
});
it("14 · regrouper une chaîne de rapprochements sans fusionner les pièces",()=>{
 const p=[row(1),row(2,{reference:"FA1"}),row(3,{sha256:row(2).sha256})];
 const v=run(...p);expect(v.groups[0].ids).toEqual(["1","2","3"]);expect(v.total).toBe(3);
 expect(run(...p.reverse())).toEqual(v);
});
it("15 · retrouver deux candidats liés uniquement par une archive",()=>{
 const v=run(row(1),row(2),row(3,{source:"archive",reference:"FA1",sha256:row(2).sha256}));
 expect(v.groups[0].history).toEqual(["3"]);expect(v.batches[0].ids).toEqual(["1","2"]);expect(v.total).toBe(2);
});
it("16 · garder les rejets et la ventilation d’un paiement groupé",()=>{
 const v=run(row(1),row(2,{reference:"FA1",source:"rejection",settlement:"grouped"}));
 expect(v.groups[0].flags).toEqual(expect.arrayContaining(["Motif de rejet à lever","Détail du paiement groupé requis"]));
});
it("17 · distinguer les lots de copropriété du même appel",()=>{
 const c={kind:"call" as const,building:"Immeuble",period:"T4"};
 const v=run(row(1,{...c,lot:"1"}),row(2,{...c,lot:"2"}));
 expect(v.groups[0].flags).toContain("Lots de copropriété distincts");
});
it("18 · remonter les ordres bancaires en attente avant les pièces courantes",()=>{
 const v=run(row(1),row(2),row(3,{source:"ledger",reference:"FA2",settlement:"pending_order"}));
 expect(v.batches[0].ids).toEqual(["2","1"]);expect(v.groups[0].priority).toBe(0);
});
it("19 · ne pas couper un groupe sur la limite du lot",()=>{
 const v=recoveryBatches(scope,{...data([row(1),row(2,{reference:"FA1"}),row(3)]),limit:1});
 expect(v.batches).toEqual([{ids:["1","2"],lane:"historique",oversized:true},{ids:["3"],lane:"historique",oversized:false}]);
});
it("20 · détecter une pièce disparue ou une preuve modifiée après reprise",()=>{
 const v=run(row(1),row(2),row(3,{source:"archive",reference:"FA1"}));
 const next=recoveryBatches(scope,{...data([row(1),row(3,{source:"archive",reference:"FA1",settlement:"partial"})]),previous:v.snapshot});
 expect(next.missing).toEqual(["2"]);expect(next.groups[0].flags).toContain("Revue à reprendre");
});
it("volume fictif · 102 historiques, 35 séparées, deux arrivées et une archive",()=>{
 const d=data([...Array.from({length:139},(_,i)=>row(i+1)),row(140,{source:"archive",reference:"FA1"})]);
 d.arrivals.slice(102,137).forEach(x=>x.separate=true);
 d.arrivals.slice(137).forEach(x=>x.received="2026-12-31T00:00:00.000Z");
 const x=recoveryBatches(scope,d);
 expect(["historique","séparé","nouveau"].map(l=>x.batches.filter(b=>b.lane===l).flatMap(b=>b.ids).length)).toEqual([102,35,2]);
 expect(new Set(x.batches.flatMap(b=>b.ids)).size).toBe(139);
 expect(x.total).toBe(139);expect(recoveryBatches(scope,{...d,previous:x.snapshot})).toEqual(x);
});
