import type { Loan, LoanAmortizationLine } from "@/generated/prisma/client";
import { toCents } from "@/lib/money-cents";
import { toParisDayKey } from "@/lib/paris-date";

type Line = Pick<LoanAmortizationLine, "period" | "dueDate" | "principalPayment" | "interestPayment" |
  "insurancePayment" | "totalPayment" | "remainingBalance">;
type Schedule = Pick<Loan, "loanType" | "amount" | "startDate" | "endDate"> & {
  amortizationLines: readonly Line[];
};
const validAmount = (n: number) => Number.isFinite(n) && n >= 0 && Number.isSafeInteger(toCents(n));
const money = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" });

// Contrôle de tout le contrat, y compris les lignes payées et hors projection.
// La durée en mois ne donne pas le nombre de lignes d'un échéancier importé.
export function checkLoanSchedule(loan: Schedule): string[] {
  if (loan.loanType === "COMPTE_COURANT") return [];
  const lines = [...loan.amortizationLines].sort((a, b) => a.period - b.period);
  if (!lines.length) return ["Aucun échéancier"];
  const issues = new Map<string, string>();
  function flag(key: string, text: string) {
    if (!issues.has(key)) issues.set(key, text);
  }
  let balance: number | null = validAmount(loan.amount) ? toCents(loan.amount) : null;
  if (balance === null || balance === 0) flag("capital", "Capital initial à vérifier");
  if (![loan.startDate, loan.endDate].every(d => Number.isFinite(d.getTime()))) return ["Dates du contrat invalides"];
  const start = toParisDayKey(loan.startDate);
  const end = toParisDayKey(loan.endDate);
  if (end < start) flag("contract", "Fin de prêt antérieure au départ");
  let previousDay = start;
  let previousPeriod = 0;
  let previousGap = 0;
  for (const line of lines) {
    const n = line.period;
    const consecutive = n === previousPeriod + 1;
    if (!Number.isSafeInteger(n) || n < 1) flag("number", "Numéro de période invalide");
    else if (n === previousPeriod) flag("duplicate", `Période n° ${n} en double`);
    else if (!consecutive) flag("gap", `Période n° ${previousPeriod + 1} manquante`);
    if (Number.isFinite(line.dueDate.getTime())) {
      const day = toParisDayKey(line.dueDate);
      if (day < previousDay) flag("order", `Date antérieure à la précédente au n° ${n}`);
      if (day > end) flag("end", `Échéance n° ${n} après la fin du prêt`);
      const gap = (Date.parse(day) - Date.parse(previousDay)) / 86400000;
      // Un intervalle isolé dans une série mensuelle reste un indice, pas une échéance inventée.
      if (previousPeriod > 1 && consecutive && previousGap >= 26 && previousGap <= 35 && gap > 45)
        flag("interval", `Intervalle de ${gap} jours avant le n° ${n} à vérifier`);
      previousDay = day;
      previousGap = gap;
    } else flag("date", `Date invalide au n° ${n}`);
    previousPeriod = n;
    const amounts = [line.principalPayment, line.interestPayment, line.insurancePayment,
      line.totalPayment, line.remainingBalance];
    if (!amounts.every(validAmount)) {
      flag("amount", `Montant invalide au n° ${n}`);
      balance = null;
      continue;
    }
    const [principal, interest, insurance, total, remaining] = amounts.map(toCents);
    const sum = principal + interest + insurance;
    if (sum !== total)
      flag("total", `Total n° ${n} de ${money.format(total / 100)} pour ${money.format(sum / 100)} de composantes`);
    if (consecutive && balance !== null && balance - principal !== remaining)
      flag("balance", `Capital restant dû incohérent au n° ${n}`);
    balance = remaining;
  }
  if (balance !== null && balance > 0) {
    flag("tail", `Capital restant après la dernière ligne · ${money.format(balance / 100)}`);
  } else if (Date.parse(end) - Date.parse(previousDay) > 31 * 86400000) {
    flag("early", "Dernière échéance plus d’un mois avant la fin prévue, à vérifier");
  }
  return [...issues.values()];
}
