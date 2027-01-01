export type LoanPaymentComponent = "principal" | "interest" | "insurance";

export type LoanComponentMatch = {
  components: LoanPaymentComponent[];
  isFullInstallment: boolean;
};

export type LoanLineReconciliationState = {
  principalPayment: number;
  interestPayment: number;
  insurancePayment: number;
  totalPayment: number;
  principalPaidAt: Date | null;
  interestPaidAt: Date | null;
  insurancePaidAt: Date | null;
};

export const LOAN_PAYMENT_COMPONENTS: Array<{
  key: LoanPaymentComponent;
  amountField: "principalPayment" | "interestPayment" | "insurancePayment";
  paidAtField: "principalPaidAt" | "interestPaidAt" | "insurancePaidAt";
}> = [
  { key: "principal", amountField: "principalPayment", paidAtField: "principalPaidAt" },
  { key: "interest", amountField: "interestPayment", paidAtField: "interestPaidAt" },
  { key: "insurance", amountField: "insurancePayment", paidAtField: "insurancePaidAt" },
];

// ============================================================
// HELPERS PURS
// ============================================================

export function roundCents(value: number): number {
  return Math.round(value * 100) / 100;
}

export function isPositiveAccountingAmount(value: number): boolean {
  return roundCents(value) > 0;
}

/**
 * Égalité au centime près (anomalie A20, 17/12/2026). L'ancienne tolérance de
 * 2 % acceptait un débit de 985 € pour une échéance d'emprunt de 1 000 € et
 * préparait une écriture débit 1 000 € / crédit 985 € : l'échéance n'est
 * rapprochée (et proposée) que si le montant est exact.
 */
export function amountMatches(actual: number, expected: number): boolean {
  return Math.abs(roundCents(actual) - roundCents(expected)) < 0.005;
}

export const AMBIGUOUS_LOAN_MESSAGE =
  "Plusieurs ventilations possibles. Pointage suspendu. Vérifiez le justificatif détaillé du prêteur.";

export type LoanFee = "interest" | "insurance";
export const LOAN_FEE_PROMPT = "Vérifiez le justificatif du prêteur et choisissez les intérêts ou l’assurance.";

export function resolveLoanComponentMatch(
  loanLine: LoanLineReconciliationState,
  transactionAmount: number
): LoanComponentMatch | "ambiguous" | "chooseFee" | null {
  const requiredComponents = LOAN_PAYMENT_COMPONENTS.filter((component) =>
    isPositiveAccountingAmount(loanLine[component.amountField])
  );
  const hasComponentAlreadyPaid = requiredComponents.some((component) =>
    Boolean(loanLine[component.paidAtField])
  );

  if (!hasComponentAlreadyPaid && amountMatches(transactionAmount, loanLine.totalPayment)) {
    return { components: requiredComponents.map((component) => component.key), isFullInstallment: true };
  }

  const candidates: LoanComponentMatch[] = [];
  for (const component of requiredComponents) {
    if (!loanLine[component.paidAtField] && amountMatches(transactionAmount, loanLine[component.amountField])) {
      candidates.push({ components: [component.key], isFullInstallment: false });
    }
  }

  const interestAndInsurance: LoanPaymentComponent[] = ["interest", "insurance"];
  const canMatchInterestAndInsurance = interestAndInsurance.every((component) => {
    const meta = LOAN_PAYMENT_COMPONENTS.find((item) => item.key === component);
    return meta && isPositiveAccountingAmount(loanLine[meta.amountField]) && !loanLine[meta.paidAtField];
  });
  const interestInsuranceAmount = loanLine.interestPayment + loanLine.insurancePayment;
  if (canMatchInterestAndInsurance && amountMatches(transactionAmount, interestInsuranceAmount)) {
    candidates.push({ components: interestAndInsurance, isFullInstallment: false });
  }

  if (candidates.length === 2 && interestAndInsurance.every(key =>
    candidates.some(c => c.components.length === 1 && c.components[0] === key)
  )) return "chooseFee";

  return candidates.length > 1 ? "ambiguous" : candidates[0] ?? null;
}

export function findLoanComponentMatch(
  loanLine: LoanLineReconciliationState,
  transactionAmount: number
): LoanComponentMatch | null {
  const match = resolveLoanComponentMatch(loanLine, transactionAmount);
  return typeof match === "string" ? null : match;
}

export function isLoanLineFullyPaidAfterMatch(
  loanLine: LoanLineReconciliationState,
  match: LoanComponentMatch
): boolean {
  return LOAN_PAYMENT_COMPONENTS.every((component) => {
    if (!isPositiveAccountingAmount(loanLine[component.amountField])) return true;
    return Boolean(loanLine[component.paidAtField]) || match.components.includes(component.key);
  });
}
