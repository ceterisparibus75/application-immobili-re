import { it, expect } from "vitest";
import { collectionPreview, type Incoming } from "./supplier-collection-preview";
import type { RecoveryItem } from "./supplier-recovery-plan";
const a={id:"A",name:"Exemple Nord",siren:"000000001"};
const b={id:"B",name:"Exemple Sud",siren:"000000002"};
const cfg={client:"groupe",mailbox:"boite-1",enabled:true,companies:[a,b]};
const rights={client:"groupe",mailbox:"boite-1",canReview:true,allowed:["A","B"]};
const one:Incoming={id:"P1",recipients:[a],item:{issuer:"Test",reference:"FA-9",date:"2026-10-10",
  kind:"invoice",sha256:"a".repeat(64),currency:"EUR",cents:10000,settlement:"unknown"}};
const two:Incoming={id:"P2",recipients:[b],item:{...one.item,kind:"call",sha256:"b".repeat(64),
  lot:"1",building:"A",period:"T4-2026"}};
const existing:RecoveryItem={...two.item,source:"syndic",id:"archive",society:"B",billedTo:"B"};
it("deux pièces du même courriel restent dans deux files distinctes",()=>{
  const plan=collectionPreview(cfg,rights,[one,two],[]);
  expect(plan.queues.map(q=>q.rows.map(r=>[r.id,r.queue]))).toEqual([[["P1","revue fournisseur"]],[["P2","revue syndic"]]]);
  expect(collectionPreview(cfg,rights,[two,one],[])).toEqual(plan);
});
it.each([{client:"tiers"},{mailbox:"boite-2"},{allowed:["A"]},{canReview:false}])("refuse hors périmètre %j",ctx=>{
  expect(()=>collectionPreview(cfg,{...rights,...ctx},[one],[])).toThrow();
});
it("boîte inactive, registre tiers ou SIREN ambigu",()=>{
  expect(()=>collectionPreview({...cfg,enabled:false},rights,[one],[])).toThrow();
  expect(()=>collectionPreview(cfg,rights,[one],[{...existing,society:"C"}])).toThrow();
  expect(()=>collectionPreview({...cfg,companies:[a,{...b,siren:a.siren}]},rights,[one],[])).toThrow();
});
it.each([[],[a,b],[{...a,name:b.name}],[{...a,siren:""}],[{...b,name:"Exemple SUD EST"}]].map(recipients=>({recipients})))("en doute, aucune attribution %#",({recipients})=>{
  const plan=collectionPreview(cfg,rights,[{...one,recipients}],[]);
  expect(plan.review).toEqual(["P1"]);
  expect(plan.queues.every(q=>!q.rows.length)).toBe(true);
});
it("même PDF entre sociétés suspend les deux affectations",()=>{
  expect(collectionPreview(cfg,rights,[one,{...two,item:one.item}],[]).review).toEqual(["P1","P2"]);
  expect(collectionPreview(cfg,rights,[one],[{...existing,sha256:one.item.sha256}]).review).toEqual(["P1"]);
});
it("historique syndic, versement partiel et double remise",()=>{
  const linked=collectionPreview(cfg,rights,[two],[existing]).queues[1].rows[0];
  expect(linked.links[0].source).toBe("syndic");
  expect(linked.queue).toBe("suspendre");
  const part=collectionPreview(cfg,rights,[{...one,item:{...one.item,settlement:"partial"}}],[]);
  expect(part.queues[0].rows[0].queue).toBe("suspendre");
  const copy=collectionPreview(cfg,rights,[one,{...one,id:"autre"}],[]);
  expect(copy.queues[0].rows.map(r=>r.queue)).toEqual(["suspendre","suspendre"]);
});
