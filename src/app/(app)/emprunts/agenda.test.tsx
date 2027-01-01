import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import EmpruntsPage from "./page";

const mocks = vi.hoisted(() => ({ findMany: vi.fn(), rights: vi.fn(), loans: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({"x-society-id":"A"}) }));
vi.mock("@/lib/active-society", () => ({ requirePageSocietyAccess: async () => "A" }));
vi.mock("@/lib/action-society", () => ({getOptionalSocietyActionContext:mocks.rights}));
vi.mock("@/lib/prisma", () => ({prisma:{loan:{findMany:mocks.findMany}}}));
vi.mock("@/actions/loan", () => ({getLoans:mocks.loans,getLoansForDebtProfile:async()=>[]}));
vi.mock("./_components/debt-comparison",()=>({DebtComparison:()=>null}));
vi.mock("./_components/debt-profile-chart",()=>({DebtProfileChart:()=>null}));
afterEach(()=>{cleanup();vi.clearAllMocks();vi.useRealTimers();});
const loan={id:"p",label:"Atelier",lender:"Banque test",status:"EN_COURS",loanType:"AMORTISSABLE",
  amount:120000,durationMonths:120,interestRate:3,amortizationLines:[],_count:{amortizationLines:120,movements:0}};
it("présente le reste à payer et distingue l’échéance passée sur la fiche du bon prêt",async()=>{
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2027-01-04T08:00:00Z"));
  mocks.rights.mockResolvedValue({});
  mocks.loans.mockResolvedValue([loan]);
  const due={principalPayment:900,interestPayment:180,insurancePayment:20,totalPayment:1100,isPaid:false};
  mocks.findMany.mockResolvedValue([{...loan,startDate:new Date("2026-11-05"),endDate:new Date("2027-01-05"),amortizationLines:[
    {...due,period:1,remainingBalance:119100,dueDate:new Date("2026-12-05")},
    {...due,period:3,remainingBalance:118200,dueDate:new Date("2027-01-05"),principalPaidAt:new Date()},
  ]}]);
  render(await EmpruntsPage());
  expect(mocks.rights).toHaveBeenCalledWith("A",{module:"banque",permission:"read"});
  expect(mocks.findMany.mock.calls[0][0].where).toEqual({societyId:"A",status:"EN_COURS",loanType:{not:"COMPTE_COURANT"}});
  const link=screen.getByRole("link",{name:/Atelier.*passée/});
  expect(link.textContent).toContain("05/12/2026");
  expect(link.textContent).toMatch(/Intérêts 180,00.*Assurance 20,00/);
  expect(link.textContent).not.toContain("Capital 900");
  expect(link.textContent).toContain("Période n° 2 manquante");
  expect(screen.getByText("À vérifier")).toBeTruthy();
  expect(link.getAttribute("href")).toBe("/emprunts/p");
  expect(link.textContent).toMatch(/1 passée à vérifier · 1\s100,00/);
  expect(link.textContent).toContain("05/01/2027 · reste 200,00");
});
it("n’interroge aucun échéancier sans le droit de lecture bancaire",async()=>{
  mocks.rights.mockResolvedValue(null);
  mocks.loans.mockResolvedValue([]);
  render(await EmpruntsPage());
  expect(mocks.findMany).not.toHaveBeenCalled();
  expect(screen.queryByText("Échéances à suivre")).toBeNull();
});
it("demande une vérification si le tableau manque au lieu de présenter un montant nul",async()=>{
  mocks.rights.mockResolvedValue({});
  mocks.loans.mockResolvedValue([{...loan,_count:{amortizationLines:0,movements:0}}]);
  mocks.findMany.mockResolvedValue([{id:"p",amortizationLines:[]}]);
  render(await EmpruntsPage());
  expect(screen.getByText("Échéancier à vérifier")).toBeTruthy();
  expect(screen.getByText("À vérifier")).toBeTruthy();
});

import { LoanQueue } from "./loan-queue";
it("recherche le bon homonyme et sépare données absentes et montants connus", () => {
  const sample = {id:"1",label:"Résidence",lender:"Alpha",missing:true,hasLines:false,issues:["Aucun échéancier"]};
  render(<LoanQueue today="2026-12-30" loans={[sample,{...sample,id:"2",lender:"Beta",hasLines:true,missing:false,issues:[],
    item:{past:1,count:1,upcoming:500,invalid:false,next:null,oldest:"2027-01-02"}}]}/>);
  fireEvent.change(screen.getByLabelText("Chercher un prêt"), {target:{value:"residence"}});
  expect(screen.getAllByRole("link")).toHaveLength(2);
  fireEvent.change(screen.getByLabelText("Prêteur"), {target:{value:"Beta"}});
  expect(screen.getByRole("link").getAttribute("href")).toBe("/emprunts/2");
  expect(screen.getByText(/Sur 30 jours/).textContent).toContain("5,00");
  fireEvent.change(screen.getByLabelText("Prêts à traiter"), {target:{value:"missing"}});
  expect(screen.queryByRole("link")).toBeNull();
  fireEvent.click(screen.getByText("Afficher tous les prêts actifs"));
  fireEvent.change(screen.getByLabelText("Prêts à traiter"), {target:{value:"missing"}});
  expect(screen.getByText(/Sur 30 jours/).textContent).toContain("Indisponible");
});

import { calendar, monthKey, remainingDates } from "./loan-calendar";
const stamp=new Date("2026-12-30T10:00:00Z");
const part={principalPayment:900,interestPayment:180,insurancePayment:20,totalPayment:1100,
  isPaid:false,principalPaidAt:stamp,interestPaidAt:null,insurancePaidAt:null,dueDate:new Date("2026-12-31T23:00:00Z")};
it("calcule les mois civils même à la fin de décembre",()=>{
  expect(monthKey("2026-12-31",1)).toBe("2027-01");
  expect(monthKey("2026-12-31",11)).toBe("2027-11");
});
it("écarte passé, lignes réglées et treizième mois, en heure de Paris",()=>{
  const list=remainingDates([part,{...part,isPaid:true},{...part,dueDate:new Date("2026-12-29T12:00Z")},
    {...part,dueDate:new Date("2027-11-30T23:00Z")}],stamp);
  expect(list).toHaveLength(1);
  expect(list[0]).toMatchObject({day:"2027-01-01",cents:20000,principal:0,interest:18000,insurance:2000});
});
it("regroupe les dates par prêteur, calcule le pic et les composantes",()=>{
  const rows=[{id:"A",label:"Un",lender:"Banque A",dates:remainingDates([part],stamp)},
    {id:"B",label:"Deux",lender:"Banque B",dates:remainingDates([{...part,interestPaidAt:stamp}],stamp)}];
  const x=calendar(rows,"2026-12-30",3);
  expect(x.peak).toEqual(["2027-01",22000]);
  expect(x.lenders).toEqual([["Banque A",20000],["Banque B",2000]]);
  expect(x.principal+x.interest+x.insurance).toBe(x.total);
  expect(calendar(rows,"2026-12-30",1).peak).toBeUndefined();
});
it("ne chiffre pas une ventilation incohérente",()=>{
  expect(remainingDates([{...part,totalPayment:1099.99}],stamp)).toEqual([]);
});
