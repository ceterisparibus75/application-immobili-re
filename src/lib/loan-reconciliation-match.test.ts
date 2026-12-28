import { expect, it } from "vitest";
import { findLoanComponentMatch, isLoanLineFullyPaidAfterMatch } from "./loan-reconciliation-match";

const line = {
  principalPayment: 100, interestPayment: 0.01, insurancePayment: 0, totalPayment: 100.01,
  principalPaidAt: null, interestPaidAt: null, insurancePaidAt: null,
};

it("refuse de repointer les intérêts seuls ou dans le total", () => {
  const interest = findLoanComponentMatch(line, 0.01)!;
  expect(interest.components).toEqual(["interest"]);
  expect(isLoanLineFullyPaidAfterMatch(line, interest)).toBe(false);
  const partial = { ...line, interestPaidAt: new Date("2027-01-02") };
  expect(findLoanComponentMatch(partial, 0.01)).toBeNull();
  expect(findLoanComponentMatch(partial, 100.01)).toBeNull();
  expect(isLoanLineFullyPaidAfterMatch(partial, findLoanComponentMatch(partial, 100)!)).toBe(true);
});

it.each(["principal", "interest", "insurance"] as const)("reconnaît le seul centime de %s", key => {
  const single = { ...line, principalPayment: 0, interestPayment: 0, [key + "Payment"]: 0.01, totalPayment: 0.01 };
  expect(findLoanComponentMatch(single, 0.01)).toEqual({ components: [key], isFullInstallment: true });
});

it("inclut le centime dans le prélèvement intérêts et assurance", () => {
  const insured = { ...line, insurancePayment: 1, totalPayment: 101.01 };
  expect(findLoanComponentMatch(insured, 1.01)?.components).toEqual(["interest", "insurance"]);
  expect(findLoanComponentMatch(insured, 101.01)?.components).toEqual(["principal", "interest", "insurance"]);
});
