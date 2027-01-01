import { expect, it, vi } from "vitest";
import { treasurySource } from "./source";
import { calculate } from "./model";

vi.mock("@/lib/prisma",()=>({ prisma:{} }));
const now = new Date("2027-01-04T10:00:00Z");
async function source(offset: number | null, count = 1, type = "AMORTISSABLE") {
  const empty={findMany:async()=>[]};
  const db={
    society:{findFirstOrThrow:async()=>({name:"SCI essai",treasuryPlan:null})},
    building:empty,lease:empty,invoice:empty,charge:empty,maintenance:empty,supplierInvoice:empty,
    journalEntryLine:{aggregate:async()=>({_sum:{}})},treasuryArbitrage:empty,
    bankAccount:{findMany:async()=>[{id:"A",bankName:"Test",accountName:"Courant",initialBalance:1000,currentBalance:1000,
      transactions:[],lastSyncAt:new Date(+now-48*3600000),syncResumeOffset:offset}]},
    loan:{findMany:async()=>[{id:"L",label:"Atelier",lender:"Banque test",startDate:new Date("2026-12-05"),endDate:new Date("2030-01-05"),loanType:type,amount:120000,movements:[],
      amortizationLines:count === 1 ? [{id:"E",period:1,dueDate:new Date("2027-01-05"),remainingBalance:119100,
        principalPayment:900,interestPayment:180,insurancePayment:20,totalPayment:1100,
        principalPaidAt:now,interestPaidAt:null,insurancePaidAt:null,isPaid:false}] : count===3 ? [1,2,3].map(period=>({
          id:"later"+period,period,dueDate:new Date(Date.UTC(2029,9+period,5)),remainingBalance:120000-40000*period,
          principalPayment:40000,interestPayment:0,insurancePayment:0,totalPayment:40000,isPaid:false,
        })) : []}]},
  };
  return treasurySource("A",now,false,db as unknown as Parameters<typeof treasurySource>[3]);
}
it("sur 1 000 € disponibles, un capital déjà réglé laisse seulement 200 € à prévoir",async()=>{
  const e=await source(null);
  expect(e.scheduleIssues?.[0]).toMatchObject({loanId:"L",label:"Atelier",lender:"Banque test"});
  expect(e.scheduleIssues?.[0].message).toContain("Capital restant après la dernière ligne");
  expect(e.accounts[0].warning).toBe(true);
  const r=calculate([e],"2027-01-04",{},false,true);
  expect(r.cash.low).toEqual({day:"2027-01-05",balance:80000});
  expect(r.future.map(x=>x.label)).toEqual(["Atelier · échéance n° 1","Atelier · échéance n° 1"]);
  expect(r.future.map(x=>x.kind)).toEqual(["interest","insurance"]);
});
it("un import interrompu laisse le disponible et le point bas inconnus",async()=>{
  const e=await source(100);
  const r=calculate([e],"2027-01-04",{},false,true);
  expect(r.initial).toBeNull();
  expect(r.cash.low).toBeNull();
});

it("signale un prêt sans tableau sans confondre échéancier hors horizon et compte courant", async () => {
  const absent=await source(null,0);
  expect(absent.scheduleIssues).toEqual([{loanId:"L",label:"Atelier",lender:"Banque test",
    message:"Prêt sans échéancier. Aucune mensualité incluse."}]);
  expect(calculate([absent],"2027-01-04",{},false,true).future).toEqual([]);
  const later=await source(null,3);
  expect(later.scheduleIssues).toEqual([]);
  expect(later.rows.filter(r=>r.kind==="principal")).toEqual([]);
  for (const other of [later,await source(null,0,"COMPTE_COURANT")])
    expect(other.scheduleIssues).toEqual([]);
});
