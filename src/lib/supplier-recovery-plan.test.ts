import { describe, expect, it } from "vitest";
import { planRecovery, type RecoveryItem } from "./supplier-recovery-plan";
const invoice: RecoveryItem = {
  id: "A1", society: "A", billedTo: "A", kind: "invoice", issuer: "ATELIER FICTIF",
  reference: "TEST-012", date: "2026-12-10", cents: 245040, currency: "EUR",
  sha256: "a".repeat(64), source: "candidate", settlement: "unknown",
};
const call: RecoveryItem = {
  ...invoice, id: "B1", society: "B", billedTo: "B", kind: "call", issuer: "SYNDIC FICTIF",
  reference: "APPEL-01", cents: 73000, building: "BETA", lot: "L2", period: "2026-T4", sha256: "b".repeat(64),
};
const other = (changes: Partial<RecoveryItem>): RecoveryItem => ({
  ...invoice, id: "A2", source: "supplier", sha256: "c".repeat(64), ...changes,
});
describe("préparation hors ligne, aucune opération financière", () => {
  it("deux files séparées sans déduction de règlement", () => {
    expect(planRecovery("A",[invoice])[0]).toMatchObject({queue:"revue fournisseur",settlement:"unknown"});
    expect(planRecovery("B",[call])[0]).toMatchObject({queue:"revue syndic",settlement:"unknown"});
  });
  it("refuse un lot multientité et un identifiant répété", () => {
    expect(()=>planRecovery("A",[invoice,call])).toThrow();
    expect(()=>planRecovery("A",[invoice,invoice])).toThrow();
  });
  it.each(["archive","supplier","inbox","ledger","rejection","syndic"] as const)("copie renommée déjà présente dans %s", source=>{
    const [row]=planRecovery("A",[invoice,other({source,reference:null,sha256:invoice.sha256})]);
    expect(row.queue).toBe("suspendre");
    expect(row.links).toEqual([expect.objectContaining({source,reason:"empreinte"})]);
  });
  it("deux messages pour une pièce, même résultat au rejeu inversé, sans mutation",()=>{
    const input=[invoice,other({source:"candidate",reference:"test 012",cents:10000})];
    const before=structuredClone(input);
    const plan=planRecovery("A",input);
    expect(plan.map(x=>x.queue)).toEqual(["suspendre","suspendre"]);
    expect(plan[0].links[0].reason).toBe("référence");
    expect(planRecovery("A",[...input].reverse())).toEqual(plan);
    expect(input).toEqual(before);
  });
  it("appel présent en charges, autre scan et autre référence, sans le transformer en dette",()=>{
    const [row]=planRecovery("B",[call,{...call,id:"B2",kind:"invoice",source:"syndic",reference:"AUTRE",sha256:null,cents:72000}]);
    expect(row.links[0].reason).toBe("immeuble et période");
    expect(row.queue).toBe("suspendre");
  });
  it.each(["possible","partial","pending_order","recorded","grouped"] as const)("indice de règlement %s",settlement=>{
    expect(planRecovery("A",[{...invoice,settlement}])[0].queue).toBe("suspendre");
    expect(planRecovery("A",[invoice,other({settlement})])[0].flags).toContain("contrôle bancaire requis");
  });
  it.each([{billedTo:null},{billedTo:"B"},{sha256:null},{reference:"--"},{issuer:null},{date:null},{cents:0},{currency:"USD"},
    {kind:"credit"},{kind:"unknown"},{kind:"statement"},{kind:"call"}] as const)("contrôle humain %j",changes=>{
    expect(planRecovery("A",[{...invoice,...changes}])[0].queue).toBe("suspendre");
  });
  it("un prix identique ne suffit pas à dédoublonner",()=>{
    expect(planRecovery("A",[invoice,other({issuer:"AUTRE",reference:"111",date:"2026-12-12"})])[0].links).toEqual([]);
  });
  it("un montant et un indice suspendent sans fusion automatique",()=>{
    expect(planRecovery("A",[invoice,other({issuer:"AUTRE",reference:"111"})])[0].links[0].reason).toBe("montant et indice");
  });
  it("refuse une date impossible, un montant fractionnaire et une empreinte tronquée",()=>{
    for(const bad of [{date:"2026-02-31"},{cents:0.1},{sha256:"abc"}])
      expect(()=>planRecovery("A",[{...invoice,...bad}])).toThrow();
  });
});
