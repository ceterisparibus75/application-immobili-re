import { describe, expect, it } from "vitest";
import { portalAmountDue } from "@/lib/portal-amount-due";
import { budget, dayOf, openItems, plan, shift, sum } from "./agenda";
const bill = {
  invoiceType:"APPEL_LOYER", invoiceNumber:"A", status:"PARTIELLEMENT_PAYE",
  dueDate:new Date("2026-12-29"),totalTTC:1000, isThirdPartyManaged:true,expectedNetAmount:900,
  payments:[{amount:300}],creditNotes:[{totalTTC:-200,status:"VALIDEE",invoiceType:"AVOIR"}],
};
describe("Calendrier locataire",()=>{
  it("retrouve le TTC après règlement et avoir sans transmettre les relations",()=>{
    expect(openItems([bill])).toEqual([{day:"2026-12-29",kind:"Loyer",ref:"A",cents:50000}]);
  });
  it.each(["LITIGIEUX","ANNULEE","PAYE","BROUILLON"])("écarte %s",status=>{
    expect(openItems([{...bill,status}])).toEqual([]);
  });
  it("conserve le seuil et les dépôts de la carte",()=>{
    const rows=[500.01,500.02,600].map(totalTTC=>({...bill,totalTTC,invoiceType:"DEPOT_DE_GARANTIE",invoiceNumber:null}));
    const items=openItems(rows);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({kind:"Dépôt de garantie",ref:"Sans numéro"});
    expect(sum(items)).toBe(10002);
    expect(portalAmountDue(rows).amountDue).toBe(100.02);
  });
  it("calcule au jour parisien même à la bascule horaire",()=>{
    expect(dayOf(new Date("2026-03-29T22:15:00Z"))).toBe("2026-03-30");
    expect(shift("2026-10-24",6)).toBe("2026-10-30");
    expect(shift("2026-12-30",6)).toBe("2027-01-05");
  });
  it("inclut les dates passées et la date limite, exclut le lendemain",()=>{
    const rows=openItems(["2027-01-06","2027-01-05","2026-12-29"].map(d=>({...bill,dueDate:new Date(d)})));
    expect(plan(rows,"2027-01-05",99999)).toEqual({total:100000,first:"2027-01-05",missing:0});
    expect(plan(rows,"2027-01-05",100000).first).toBe("");
  });
  it("isole une date invalide sans perdre le montant",()=>{
    expect(plan(openItems([{...bill,dueDate:new Date(NaN)}]),"2026-12-30",0).missing).toBe(50000);
  });
  it.each(["-1","1.111","1e4","", "12,","1000000000"])("refuse %s",raw=>expect(budget(raw)).toBeNull());
  it.each(["0,01","0.01"])("lit %s",raw=>expect(budget(raw)).toBe(1));
  it("ne tronque pas le calcul aux premières lignes",()=>{
    expect(sum(openItems(Array(10001).fill(bill)))).toBe(500050000);
  });
});
