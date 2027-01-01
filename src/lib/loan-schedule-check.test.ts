import { expect, it } from "vitest";
import { checkLoanSchedule } from "./loan-schedule-check";

function line(period: number, patch = {}) {
  return {period, dueDate:new Date(Date.UTC(2027,period,1)), principalPayment:1000, interestPayment:20,
    insurancePayment:5, totalPayment:1025, remainingBalance:3000-period*1000, ...patch};
}
const loan = {loanType:"AMORTISSABLE" as const, amount:3000, startDate:new Date("2027-01-01"),endDate:new Date("2027-04-01")};
const check = (...lines: ReturnType<typeof line>[]) => checkLoanSchedule({...loan,amortizationLines:lines}).join(" ");
it("lit les périodes dans l’ordre sans confondre l’ordre de saisie et celui des dates",()=>{
  expect(check(line(3),line(1),line(2))).toBe("");
});
it("repère le début manquant, une mensualité omise, un doublon et une fin tronquée",()=>{
  expect(check(line(2),line(3))).toContain("n° 1 manquante");
  expect(check(line(1),line(3))).toContain("n° 2 manquante");
  expect(check(line(1),line(1),line(3))).toContain("n° 1 en double");
  expect(check(line(1),line(2))).toMatch(/dernière ligne · 1\s000,00/);
});
it("vérifie les totaux et le solde au centime même sur une ligne déjà payée",()=>{
  expect(check(line(1,{totalPayment:1025.01,isPaid:true}))).toContain("Total n° 1");
  expect(check(line(1,{remainingBalance:1999.99}))).toContain("Capital restant dû incohérent");
  expect(check(line(1,{interestPayment:-1}))).toContain("Montant invalide");
  expect(check(line(1,{interestPayment:NaN}))).toContain("Montant invalide");
});
it("signale dates inversées, invalides, hors contrat et interruption du rythme mensuel",()=>{
  expect(check(line(1),line(2,{dueDate:new Date("2027-01-30")}))).toContain("antérieure");
  expect(check(line(1,{dueDate:new Date(NaN)}))).toContain("Date invalide");
  expect(check(line(1),line(2),line(3,{dueDate:new Date("2027-05-01")}))).toMatch(/après la fin.*Intervalle de 61 jours/);
});
it("admet deux parts datées du même jour avec deux périodes distinctes",()=>{
  expect(check(line(1),line(2,{dueDate:line(1).dueDate}),line(3))).toBe("");
});
it("admet un remboursement unique, un compte courant et un différé de capital",()=>{
  expect(checkLoanSchedule({...loan,loanType:"BULLET",amortizationLines:[line(1,{dueDate:loan.endDate,principalPayment:3000,totalPayment:3025,remainingBalance:0})]})).toEqual([]);
  expect(checkLoanSchedule({...loan,loanType:"COMPTE_COURANT",amortizationLines:[]})).toEqual([]);
  expect(checkLoanSchedule({...loan,loanType:"IN_FINE",amortizationLines:[1,2,3].map(i=>line(i,{principalPayment:i===3?3000:0,totalPayment:i===3?3025:25,remainingBalance:i===3?0:3000}))})).toEqual([]);
});
it("ne suppose pas un remboursement mensuel pour un contrat trimestriel",()=>{
  expect(checkLoanSchedule({...loan,endDate:new Date("2027-10-01"),amortizationLines:[1,2,3].map(i=>line(i,{dueDate:new Date(Date.UTC(2027,i*3,1))}))})).toEqual([]);
});
