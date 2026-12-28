export const example = {
  rent: "102000", expenses: "12000", debt: "650000",
  priceA: "1500000", costsA: "25000", priceB: "1520000", costsB: "55000",
};
export type Scenario = typeof example;

function cents(value: string) {
  const match = /^(\d{1,12})(?:[,.](\d{1,2}))?$/.exec(value.trim());
  return match ? Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0")) : NaN;
}

export function compareSale(draft: Scenario) {
  const rent = cents(draft.rent);
  const expenses = cents(draft.expenses);
  const debt = cents(draft.debt);
  const annual = rent - expenses;
  function offer(price: number, costs: number) {
    return { net: price - costs - debt, yieldRate: annual / price };
  }
  const a = cents(draft.priceA);
  const b = cents(draft.priceB);
  const feesA = cents(draft.costsA);
  const feesB = cents(draft.costsB);
  if (![rent, expenses, debt, a, b, feesA, feesB].every(Number.isSafeInteger) || !a || !b) return null;
  const A = offer(a, feesA);
  const B = offer(b, feesB);
  return { A, B, annual, difference: A.net - B.net };
}
