import { describe, expect, it } from "vitest";
import { amortizationLineInForce, loanOutstandingAt, outstandingFromLineInForce } from "./loan-outstanding";
import { buildDebtProfile, type LoanForProfile } from "./loan-debt-profile";

const TODAY = new Date(2026, 11, 15); // 15 décembre 2026

// Scénario de l'audit (A54/A55) : 30 000 € empruntés, 20 000 € restant dus au
// 15/12 (échéance du 25/11 passée), 10 000 € après l'échéance du 25/12, 0 € à la dernière.
const LINES = [
  { period: 1, dueDate: new Date(2026, 9, 25), remainingBalance: 25_000, totalPayment: 5_100 },
  { period: 2, dueDate: new Date(2026, 10, 25), remainingBalance: 20_000, totalPayment: 5_100 },
  { period: 3, dueDate: new Date(2026, 11, 25), remainingBalance: 10_000, totalPayment: 10_100 },
  { period: 4, dueDate: new Date(2027, 0, 25), remainingBalance: 0, totalPayment: 10_050 },
];

describe("loanOutstandingAt — capital restant dû à une date (A55)", () => {
  it("prend la dernière échéance passée, jamais une échéance future", () => {
    const res = loanOutstandingAt({ amount: 30_000, amortizationLines: LINES }, TODAY);
    expect(res.remainingBalance).toBe(20_000);
    expect(res.currentPayment).toBe(5_100);
    expect(res.currentLine?.period).toBe(2);
  });

  it("compte l'échéance du jour comme passée", () => {
    expect(loanOutstandingAt({ amount: 30_000, amortizationLines: LINES }, new Date(2026, 11, 25)).remainingBalance).toBe(10_000);
  });

  it("rend le capital emprunté et la première mensualité sans échéance passée", () => {
    const res = loanOutstandingAt({ amount: 30_000, amortizationLines: LINES }, new Date(2026, 8, 1));
    expect(res.remainingBalance).toBe(30_000);
    expect(res.currentPayment).toBe(5_100);
    expect(res.currentLine).toBeNull();
  });

  it("rend une mensualité nulle une fois l'emprunt soldé", () => {
    const res = loanOutstandingAt({ amount: 30_000, amortizationLines: LINES }, new Date(2027, 1, 1));
    expect(res).toMatchObject({ remainingBalance: 0, currentPayment: 0 });
  });

  it("ne dépend pas de l'ordre des lignes", () => {
    expect(amortizationLineInForce([...LINES].reverse(), TODAY)?.period).toBe(2);
  });

  it("outstandingFromLineInForce : ligne déjà sélectionnée par la requête de la liste", () => {
    expect(outstandingFromLineInForce(30_000, { remainingBalance: 20_000 })).toBe(20_000);
    expect(outstandingFromLineInForce(30_000, undefined)).toBe(30_000);
  });

  it("frise du profil de dette alignée sur la liste ; courbe en fin de mois", () => {
    const loan: LoanForProfile = {
      id: "l1",
      label: "Prêt travaux",
      lender: "Banque",
      amount: 30_000,
      status: "EN_COURS",
      loanType: "AMORTISSABLE",
      startDate: new Date(2026, 8, 25),
      endDate: new Date(2027, 0, 25),
      durationMonths: 4,
      amortizationLines: LINES,
    };
    const profile = buildDebtProfile([loan], TODAY);
    // Même CRD que la liste des emprunts et que l'évaluation IA (avant : 10 000 €)
    expect(profile.timeline[0].currentCrd).toBe(20_000);
    // La courbe garde la convention « encours en fin de mois », affichée comme telle
    expect(profile.extinctionCurve[0]).toEqual({ month: "2026-12", totalCrd: 10_000 });
  });
});
