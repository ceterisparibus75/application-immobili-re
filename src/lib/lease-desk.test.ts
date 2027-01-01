import {describe,it,expect} from "vitest";
import {calendar,changes,checkDraft,linkDecision,missing,money,net,portion,proposedSlot,settlement,slots,taxRisk} from "./lease-desk";

const tenant={leaseId:null,tenantId:"A",buildingId:null,lotId:null};
const lease={id:"B",tenantId:"A",lots:[{id:"bureau",buildingId:"I"},{id:"parking",buildingId:"I"}]};
const decide=(d:Parameters<typeof linkDecision>[0],lot="parking")=>linkDecision(d,lease,lot);
const draft=slots.map(slot=>({slot,proof:true,valid:true}));
describe("Revue baux, preuves et soldes",()=>{
 it("31 conserve le périmètre locataire",()=>expect(decide(tenant)).toBe("Confirmer"));
 it("31 ne propose pas une nouvelle visibilité",()=>expect(decide({...tenant,tenantId:null})).toBe("Visibilité à examiner"));
 it("32 accepte un parking secondaire",()=>expect(decide({...tenant,leaseId:"B"})).toBe("Confirmer"));
 it("32 refuse un lot étranger",()=>expect(decide(tenant,"inconnu")).toBe("Incompatible"));
 it.each([{buildingId:"X"},{lotId:"bureau"},{leaseId:"Z"},{tenantId:"Y"}])("32 ne remplace pas %j",field=>expect(decide({...tenant,...field})).toBe("Incompatible"));
 it("39 ignore la ligne déjà enregistrée",()=>expect(decide({...tenant,leaseId:"B",lotId:"parking"})).toBe("Déjà lié"));
 it("41 distingue appels et annuel",()=>expect(["Appel T1 2026","Q2","Fonds T3","T4","Décompte"].map(x=>proposedSlot(x))).toEqual(slots));
 it("41 ne déduit pas le trimestre du nom seul sans repère",()=>expect(proposedSlot("Appel 2026","CALL")).toBe("Trimestre à préciser"));
 it("41 ne compte pas deux T2 comme T3",()=>expect(missing(["T1","T2","T2","T4","Annuel"])).toEqual(["T3"]));
 it("44 neutralise les arrondis flottants",()=>expect(net(money("0,1")!,money("0.20")!,0,30)).toEqual({ok:true,delta:0,amount:30}));
 it("44 conserve un report signé",()=>expect(net(12000,-1000,500,10500).ok).toBe(true));
 it("44 indique un centime d’écart",()=>expect(net(12000,0,500,11499).delta).toBe(1));
 it("44 crédit non signé",()=>expect(net(12000,0,-500,12500).ok).toBe(false));
 it.each([""," ","1,123","1e4","NaN"])("44 ne transforme pas %j en zéro",x=>expect(money(x)).toBeNull());
 it("47 alerte sur taxe foncière",()=>expect(taxRisk("Taxe",["TEOM 2026"])).toBe(true));
 it("47 pas de rapprochement à partir du montant",()=>expect(taxRisk("Fonds",["Taxe"])).toBe(false));
 it("48 et 57 conservent le centime sur trois exercices",()=>{
   const p=[2024,2025,2026].map(y=>portion("2024-12-31","2026-01-01",y,10001)!);
   expect(p.reduce((a,b)=>a+b.share,0)).toBe(10001);expect(p.map(x=>x.covered)).toEqual([1,365,1]);
 });
 it("48 refuse les dates inversées",()=>expect(portion("2026-05-01","2026-04-30",2026,1)).toBeNull());
 it("51 et 52 séparent avant, après, trou et recouvrement",()=>{
   const p=calendar(2024,"2024-02-01","2024-04-30",[{start:"2024-02-01",end:"2024-02-28"},{start:"2024-03-01",end:"2024-03-15"},{start:"2024-03-15",end:"2024-04-30"}]);
   expect(p.map(x=>x.count)).toEqual([31,28,1,14,1,46,245]);expect(p[2].kind).toBe("Sans titulaire");expect(p[4].kind).toBe("Chevauchement");
 });
 it("52 un historique inconnu n’est pas une vacance",()=>expect(calendar(2026,"2025-01-01","2026-12-31",[])[0].kind).toContain("non renseigné"));
 it("53 et 54 règlement groupé partiel avec un avoir",()=>expect(settlement(60000,20500,19000,true)).toEqual({balance:20500,label:"Groupé · partiel"}));
 it("53 conserve un excédent",()=>expect(settlement(50,60,0,false).balance).toBe(-10));
 it("58 vérifie le dossier complet",()=>expect(checkDraft(draft)).toBe(""));
 it("58 bloque le décompte manquant",()=>expect(checkDraft(draft.slice(0,4))).toContain("Annuel"));
 it("58 bloque la pièce illisible",()=>expect(checkDraft([...draft,{...draft[0],proof:false}])).toContain("inaccessible"));
 it("58 bloque un montant non confirmé",()=>expect(checkDraft([...draft,{...draft[0],valid:false}])).toContain("confirmer"));
 it("60 écarte les pièces inchangées",()=>expect(changes({a:"1",b:"2",c:"3"},{a:"1",b:"4",d:"5"})).toEqual([{id:"b",status:"Modification"},{id:"c",status:"Retrait"},{id:"d",status:"Ajout"}]));
});

import {families,unitReview,compareUnits,verifyParts} from "./lease-desk";
describe("Volumes et familles",()=>{
 const base={id:"base",versionOf:null,versionNumber:1};
 const newer={id:"n",versionOf:"base",versionNumber:3};
 it("sélectionne la version active la plus récente dans le désordre",()=>{
   const active=families([newer,base,{...newer,id:"m",versionNumber:2}]);
   expect(active(base)).toBe("n");expect(active(newer)).toBe("n");
 });
 it("ne promeut pas un enfant isolé",()=>expect(families([newer])(newer)).toBeUndefined());
 it("signale deux versions concurrentes de même numéro",()=>expect(families([base,newer,{...newer,id:"autre"}])(base)).toBeUndefined());
 it("ne mélange pas deux familles",()=>{
   const other={...base,id:"other"};
   expect(families([newer,other,base])(other)).toBe("other");
 });
 it.each([1,99,100,101,200,201,1001,5001])("vérifie %i références une seule fois",async n=>{
   const ids=Array.from({length:n},(_,i)=>String(i));
   const parts:number[]=[];
   const hashes=await verifyParts([...ids,"0"],async part=>{
     parts.push(part.length);return Object.fromEntries(part.map(k=>[k,"ok"]));
   });
   expect(Object.keys(hashes!)).toEqual(ids);expect(parts.length).toBe(Math.ceil(n/100));
   expect(Math.max(...parts)).toBeLessThanOrEqual(100);
 });
 it("écarte toutes les réponses si le droit ou la source change pendant le deuxième lot",async()=>{
   let calls=0;
   expect(await verifyParts(Array.from({length:250},(_,i)=>String(i)),async()=>++calls===2?null:{a:"oui"})).toBeNull();
   expect(calls).toBe(2);
 });
});
describe("Tantièmes de copropriété",()=>{
 const rows=[{lotNumber:"B1",tantiemes:950},{lotNumber:" P-01 ",tantiemes:50}];
 const copro={totalTantiemes:1000,lots:rows};
 it("rapproche le parking par numéro, jamais par surface",()=>{
   const r=unitReview(copro,["B1","p-01"]);expect(r.sum).toBe(1000);expect(r.lookup("p-01").units).toBe(50);
   expect(r.lookup("P-1").units).toBeNull();
 });
 it("refuse deux numéros de copropriété identiques",()=>expect(unitReview({...copro,lots:[...rows,rows[1]]},["P-01"]).lookup("P-01").units).toBeNull());
 it("refuse deux correspondances locales",()=>expect(unitReview(copro,["P-01","p-01 "]).lookup("P-01").units).toBeNull());
 it("n'invente pas de tantièmes sans copropriété",()=>expect(unitReview(null,["B1"]).lookup("B1").units).toBeNull());
 it("signale les écarts de total",()=>expect(unitReview({...copro,lots:[rows[0]]},["B1"]).sum).toBe(950));
 it.each(["-1","1.5","1001","1e2"])("écarte %s",v=>expect(compareUnits(v,50,1000)).toContain("Entier attendu"));
 it("distingue zéro de l’absence de lecture",()=>{
   expect(compareUnits("",50,1000)).toBe("");expect(compareUnits("0",50,1000)).toContain("-50");
 });
});
