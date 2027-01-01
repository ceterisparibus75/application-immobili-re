// @vitest-environment node
import {it, expect} from "vitest";
import {recipientReview, type RecipientEvidence} from "./supplier-recipient-review";
const companies = [{id:"A",name:"Exemple Nord",siren:"000000001"},{id:"B",name:"Exemple Sud",siren:"000000002"}];
const box={client:"test",mailbox:"test",enabled:true,companies};
const rights={client:"test",mailbox:"test",canReview:true,allowed:["A","B"]};
const block:RecipientEvidence["blocks"][number]={origin:"buyer",medium:"pdf",name:"Exemple Nord",number:"000 000 001"};
const b={...block,name:"Exemple Sud",number:"000000002"};
const f:RecipientEvidence={id:"p",client:"test",mailbox:"test",role:"primary",blocks:[block],
 item:{issuer:"Test",reference:"FA-9",date:"2026-10-10",kind:"invoice",sha256:"a".repeat(64),currency:"EUR",cents:10000,settlement:"unknown"}};
const g={...f,id:"q",blocks:[b],item:{...f.item,sha256:"b".repeat(64)}};
const run=(...rows:RecipientEvidence[])=>recipientReview(box,rights,rows,[]);
it("01 · refuser une pièce injectée depuis une autre boîte ou un autre client",()=>{
 for(const z of [{client:"T"},{mailbox:"X"}])expect(()=>run({...f,...z})).toThrow();
 expect(()=>recipientReview(box,{...rights,allowed:["A"]},[f],[])).toThrow();
});
it("02 · ne pas confondre SIREN déduit et identifiant lu",()=>{
 for(const origin of ["inferred","sender"] as const)expect(run({...f,blocks:[{...block,origin}]}).review).toHaveLength(1);
});
it("03 · normaliser SIREN espacé et SIRET sans perdre les zéros",()=>{
 for(const number of ["000 000 001","000 000 001 00001"])expect(run({...f,blocks:[{...block,number}]}).queues[0].rows[0].id).toBe("p");
 for(const number of ["","000000000","000000001x","0000000012"])expect(run({...f,blocks:[{...block,number}]}).review).toHaveLength(1);
});
it("04 · expliquer un identifiant extérieur sans exposer de tiers",()=>{
 const r=run({...f,blocks:[{...block,number:"000000009",name:"Tiers"}]});
 expect(r.review[0].reasons).toContain("Société hors sélection");
 expect(JSON.stringify(r)).not.toContain("Tiers");
});
it("05 · signaler un nom contradictoire malgré un identifiant connu",()=>{
 expect(run({...f,blocks:[{...block,name:b.name}]}).review[0].reasons).toContain("Nom et identifiant discordants");
});
it("06 · séparer destinataires multiples et supports complémentaires",()=>{
 expect(run({...f,blocks:[block,b]}).review[0].reasons).toContain("Plusieurs destinataires dans un support");
 expect(run({...f,blocks:[block,{...block,medium:"xml"}]})).toEqual(run(f));
});
it("07 · suspendre une contradiction PDF et XML sans affectation",()=>{
 const x=run({...f,blocks:[block,{...b,medium:"xml"}]});
 expect(x.review[0].reasons).toContain("Destinataires PDF et XML discordants");
 expect(x.queues.flatMap(q=>q.rows)).toHaveLength(0);
});
it("08 · isoler l’empreinte invalide sans perdre les autres documents",()=>{
 const x=run({...f,item:{...f.item,sha256:"invalide"}},g);
 expect(x.review[0].id).toBe("p");expect(x.queues[1].rows).toHaveLength(1);
});
it("09 · bloquer les copies contradictoires même avec un destinataire non prouvé",()=>{
 for(const blocks of [[b],[]]){const x=run(f,{...g,blocks,item:{...g.item,sha256:"A".repeat(64)}});
 expect(x.review.map(r=>r.id)).toEqual(["p","q"]);expect(x.queues.flatMap(q=>q.rows)).toHaveLength(0);}
});
it("10 · rattacher une annexe sans deuxième facture et isoler les annexes douteuses",()=>{
 const annexe={...g,role:"attachment" as const,parent:"p",blocks:[block]};
 const x=run(f,annexe);expect(x.attachments).toEqual([{id:"q",parent:"p"}]);
 expect(x.queues.flatMap(q=>q.rows)).toHaveLength(1);
 for(const z of [{parent:"inconnu"},{blocks:[b]},{blocks:[]},{item:f.item}])expect(run(f,{...annexe,...z}).review.some(r=>r.id==="q")).toBe(true);
 expect(run(annexe,f)).toEqual(x);
});
