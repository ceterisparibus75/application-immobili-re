import { roundCents } from "./invoice-rounding";

export const fields = {
  total: "Dépense du local (€ HT)",
  excluded: "Frais exclus (€ HT)",
  vacant: "Vacance (€ HT)",
  disputed: "Montant contesté (€ HT)",
  share: "Part prévue au bail (%)",
  provisions: "Provisions de la période (€ HT)",
};

export type Amounts = Record<keyof typeof fields, string>;
export type Clause = "pending" | "confirmed" | "owner";

function hundredths(raw: string) {
  const clean = raw.trim().replace(",", ".");
  if (!/^\d{1,9}(?:\.\d{1,2})?$/.test(clean)) return NaN;
  return Math.round(Number(clean) * 100);
}

/** One unit, one expense, one period with constant allocation. Amounts in cents. */
export function reviewExpense(input: Amounts, clause: Clause, reference: string) {
  const [total, excluded, vacant, disputed, share, provisions] =
    (Object.keys(fields) as (keyof Amounts)[]).map(key => key === "share" && clause === "owner" ? 0 : hundredths(input[key]));
  if (![total, excluded, vacant, disputed, share, provisions].every(Number.isFinite)
    || total === 0 || share > 10000) {
    return { error: "Indiquez une dépense positive, des montants positifs ou nuls et une part de 0 à 100 %, avec deux décimales au maximum." } as const;
  }
  const eligible = total - excluded - vacant - disputed;
  if (eligible < 0) return { error: "Les parts exclues, vacantes et contestées dépassent la dépense." } as const;
  const known = (clause === "confirmed" || clause === "owner") && !!reference.trim();
  // Product is at most 10^15, exactly representable before rounding.
  const tenant = known && clause === "confirmed"
    ? Math.round(roundCents(eligible * share / 1_000_000) * 100) : 0;
  const pending = disputed + (known ? 0 : eligible);
  const owner = total - tenant - pending;
  return { tenant, owner, pending, eligible, balance: known && !pending ? tenant - provisions : null, known };
}
