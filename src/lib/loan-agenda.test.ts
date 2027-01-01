import { expect, it } from "vitest";
import { loanAgenda } from "./loan-agenda";

const now = new Date("2027-01-03T23:15:00Z");
const due = {
  dueDate: now, isPaid: false, principalPayment: 900, interestPayment: 180, insurancePayment: 20,
  principalPaidAt: null, interestPaidAt: null, insurancePaidAt: null, totalPayment: 1100,
};
it("inclut la première échéance à Paris, assurance comprise et exclut le 31e jour", () => {
  const x = loanAgenda([{ ...due, dueDate: new Date("2027-02-02T23:00:00Z") }, due], now);
  expect(x.next).toMatchObject({ day: "2027-01-04", cents: 110000, partial: false });
  expect(x.upcoming).toBe(110000);
});
it("sépare le retard à vérifier de la part restante sans redébiter le capital", () => {
  const x = loanAgenda([ { ...due, dueDate: new Date("2026-09-01") }, { ...due, principalPaidAt: now },
    { ...due, isPaid: true } ], now);
  expect(x).toMatchObject({ past: 110000, count: 1, upcoming: 20000, next: { partial: true } });
});
it("conserve l’assurance même après la dernière part de capital", () => {
  expect(loanAgenda([{ ...due, interestPaidAt: now, principalPaidAt: now }], now).upcoming).toBe(2000);
});
it("signale un tableau incohérent ou illisible", () => {
  for (const patch of [{ totalPayment: 1000 }, { interestPayment: NaN }, { dueDate: new Date(NaN) }])
    expect(loanAgenda([{ ...due, ...patch }], now).invalid).toBe(true);
});

it("regroupe les parts du même jour de Paris et repère la date passée la plus ancienne", () => {
  const x = loanAgenda([
    { ...due, dueDate: new Date("2026-12-15") },
    { ...due, principalPaidAt: now, interestPaidAt: now },
    { ...due, dueDate: new Date("2026-11-05") },
    { ...due, dueDate: new Date("2027-01-04T12:00Z"), principalPaidAt: now, insurancePaidAt: now },
  ], now);
  expect(x.oldest).toBe("2026-11-05");
  expect(x.next).toEqual({day:"2027-01-04", cents:20000, partial:true, principal:0, interest:18000, insurance:2000});
  expect(x.upcoming).toBe(20000);
});
it("conserve un centime d’intérêts sans afficher les parts soldées", () => {
  const x = loanAgenda([{ ...due, principalPaidAt:now, insurancePaidAt:now, interestPayment:0.01, totalPayment:920.01 }],now);
  expect(x.next).toMatchObject({cents:1, principal:0, interest:1, insurance:0});
});
