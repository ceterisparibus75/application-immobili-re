import { windows } from "./treasury/model";
import type { AmortizationLine } from "@/actions/loan-shared";

import { loanOutstandingAt } from "@/lib/loan-outstanding";

export type LoanForProfile = {
  id: string;
  label: string;
  lender: string | null;
  amount: number;
  status: "EN_COURS" | "TERMINE" | "REMBOURSE_ANTICIPE";
  loanType: "AMORTISSABLE" | "IN_FINE" | "BULLET" | "OBLIGATION" | "COMPTE_COURANT";
  startDate: Date;
  endDate: Date;
  durationMonths: number;
  amortizationLines: Array<{
    period: number;
    dueDate: Date;
    remainingBalance: number;
  }>;
};

export type LoanTimelineItem = {
  id: string;
  label: string;
  lender: string;
  startDate: Date;
  endDate: Date;
  amount: number;
  currentCrd: number;
  monthsRemaining: number;
  progressPct: number;
  urgency: "critical" | "soon" | "normal";
};

export type DebtMonthPoint = {
  month: string; // "YYYY-MM"
  totalCrd: number;
};

export type DebtProfile = {
  timeline: LoanTimelineItem[];
  extinctionCurve: DebtMonthPoint[];
};

function toMonthKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function startOfMonth(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), 1);
}

function addMonths(d: Date, n: number): Date {
  return new Date(d.getFullYear(), d.getMonth() + n, 1);
}

function monthDiff(from: Date, to: Date): number {
  return (to.getFullYear() - from.getFullYear()) * 12 + (to.getMonth() - from.getMonth());
}

export function buildDebtProfile(loans: LoanForProfile[], today: Date = new Date()): DebtProfile {
  const todayMonthStart = startOfMonth(today);

  const activeLoans = loans.filter(
    (l) => l.status === "EN_COURS" && l.loanType !== "COMPTE_COURANT"
  );

  if (activeLoans.length === 0) return { timeline: [], extinctionCurve: [] };

  // --- Timeline ---
  const timeline: LoanTimelineItem[] = activeLoans.map((loan) => {
    // Capital restant dû À LA DATE DU JOUR, même règle que la liste des emprunts et
    // l'évaluation IA (audit A55) : l'échéance du 25 n'est pas déduite avant le 25.
    const currentCrd = loanOutstandingAt(loan, today).remainingBalance;

    const endDate = new Date(loan.endDate);
    const monthsRemaining = Math.max(0, monthDiff(todayMonthStart, startOfMonth(endDate)));

    const progressPct = Math.min(
      100,
      Math.max(0, loan.amount > 0 ? Math.round(((loan.amount - currentCrd) / loan.amount) * 100) : 0)
    );

    const urgency: "critical" | "soon" | "normal" =
      monthsRemaining < 12 ? "critical" : monthsRemaining <= 36 ? "soon" : "normal";

    return {
      id: loan.id,
      label: loan.label,
      lender: loan.lender ?? "",
      startDate: new Date(loan.startDate),
      endDate,
      amount: loan.amount,
      currentCrd,
      monthsRemaining,
      progressPct,
      urgency,
    };
  });

  // --- Extinction curve ---
  // Convention voulue : chaque point est l'encours EN FIN DE MOIS, après les
  // échéances du mois (le point du mois courant anticipe donc l'échéance à venir
  // du mois) ; l'interface l'affiche comme tel (« Encours en fin de mois »).
  // Plage : mois courant → mois de fin du dernier emprunt
  const maxEndDate = activeLoans.reduce((max, l) => {
    const ed = startOfMonth(new Date(l.endDate));
    return ed > max ? ed : max;
  }, todayMonthStart);

  // Index des lignes par emprunt : Map<loanId, sorted lines>
  const linesIndex = new Map<string, typeof activeLoans[0]["amortizationLines"]>();
  for (const loan of activeLoans) {
    linesIndex.set(
      loan.id,
      [...loan.amortizationLines].sort((a, b) => a.period - b.period)
    );
  }

  const extinctionCurve: DebtMonthPoint[] = [];
  let cursor = todayMonthStart;

  while (cursor <= maxEndDate) {
    const cursorEnd = addMonths(cursor, 1); // premier jour du mois suivant
    let totalCrd = 0;

    for (const loan of activeLoans) {
      const lines = linesIndex.get(loan.id)!;
      // Derniere ligne avec dueDate strictement avant le debut du mois suivant
      let best: (typeof lines)[0] | undefined;
      for (const line of lines) {
        if (new Date(line.dueDate) < cursorEnd) {
          best = line;
        } else {
          break;
        }
      }
      totalCrd += best !== undefined ? best.remainingBalance : loan.amount;
    }

    extinctionCurve.push({ month: toMonthKey(cursor), totalCrd });
    cursor = addMonths(cursor, 1);
  }

  return { timeline, extinctionCurve };
}
type Scenario = { company: string; offer: string };
export type SimulatedDue = Scenario & {
  line: AmortizationLine;
  settled: boolean;
};

const cents = (amount: number) => Math.round(amount * 100);

// Only synthetic, whole instalments. A settled duplicate is already in opening cash.
export function projectDebt(scope: Scenario, start: string, openingCents: number | null, rows: SimulatedDue[]) {
  const unique = new Map<number, SimulatedDue>();
  for (const row of rows) {
    if (row.company !== scope.company || row.offer !== scope.offer) continue;
    const { line } = row;
    const previous = unique.get(line.period);
    if (previous) {
      const other = previous.line;
      if (+other.dueDate !== +line.dueDate || other.principalPayment !== line.principalPayment ||
        other.interestPayment !== line.interestPayment || other.insurancePayment !== line.insurancePayment ||
        other.totalPayment !== line.totalPayment) return null;
      if (previous.settled) continue;
    }
    unique.set(line.period, row);
  }

  const pending = Array.from(unique.values()).filter(row => !row.settled)
    .map(({ line }) => ({ ...line, day: line.dueDate.toISOString().slice(0, 10) }));
  function horizon(weekly: boolean) {
    let balance = openingCents;
    return windows(start, weekly).map(({ start: from, end }) => {
      let principal = 0, interest = 0, insurance = 0, count = 0;
      for (const line of pending) {
        if (line.day < from || line.day >= end) continue;
        principal += cents(line.principalPayment);
        interest += cents(line.interestPayment);
        insurance += cents(line.insurancePayment);
        count++;
      }
      const total = principal + interest + insurance;
      if (balance !== null) balance -= total;
      return { from, end, count, principal, interest, insurance, total, balance };
    });
  }
  return { weeks: horizon(true), months: horizon(false) };
}
