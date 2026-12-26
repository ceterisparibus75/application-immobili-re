import { annualAmount } from "./lease-periodicity";
import { roundCents } from "./invoice-rounding";
import type { Report } from "./dataroom-diligence-report";

type Rent = Pick<
  NonNullable<Report["indexation"]>["rows"][number],
  "lease" | "asset" | "annualHT" | "frequency" | "actual" | "recoverableAnnualHT" | "lostAnnualHT"
>;

function percent(input: string) {
  const clean = input.trim().replace(",", ".");
  return /^\d{1,3}(?:\.\d{1,2})?$/.test(clean) ? Number(clean) : NaN;
}

export function simulateIndexation(rows: Rent[], rateText: string, shareText: string) {
  const rate = percent(rateText);
  const share = percent(shareText);
  if (!(rate >= 0.01 && rate <= 100 && share >= 0 && share <= 100)) return null;
  const lines = rows
    .flatMap((r) => {
      if (r.annualHT === null || r.lostAnnualHT === null || r.recoverableAnnualHT === null) return [];
      const base = roundCents(annualAmount(r.actual, r.frequency));
      const increase = Math.min(Math.max(0, r.annualHT), Math.max(0, r.recoverableAnnualHT));
      const decrease = Math.min(0, r.annualHT);
      const change = roundCents((increase * share) / 100 + decrease);
      return [{ lease: r.lease, asset: r.asset, base, increase, decrease, change, excluded: r.lostAnnualHT }];
    })
    .sort((a, b) => Math.abs(b.change) - Math.abs(a.change));
  if (!lines.length) return null;
  const sum = (key: "base" | "increase" | "decrease" | "change" | "excluded") =>
    roundCents(lines.reduce((acc, item) => acc + item[key], 0));
  const base = sum("base");
  const change = sum("change");
  const projected = roundCents(base + change);
  const scenarios = [-50, 0, 50].flatMap((bp) => {
    const yieldBp = Math.round(rate * 100) + bp;
    if (yieldBp < 1 || yieldBp > 10000) return [];
    const value = (rent: number) => roundCents((rent * 10000) / yieldBp);
    const before = value(base);
    const after = value(projected);
    return [{ rate: yieldBp / 100, central: bp === 0, before, after, delta: roundCents(after - before) }];
  });
  return {
    lines,
    base,
    projected,
    change,
    increase: sum("increase"),
    decrease: sum("decrease"),
    excluded: sum("excluded"),
    scenarios,
  };
}

export function moneyInput(text: string) {
  const clean = text.trim().replace(",", ".");
  if (!/^(?:\d{1,12}|\d{1,3}(?:[ \u00a0\u202f]\d{3}){1,3})(?:\.\d{1,2})?$/.test(clean)) return NaN;
  return Number(clean.replace(/[ \u00a0\u202f]/g, ""));
}

export function testPurchase(
  model: NonNullable<ReturnType<typeof simulateIndexation>>,
  priceText: string,
  expenseText: string,
  vacancyText: string,
  targetText: string,
) {
  const vacancy = percent(vacancyText);
  const expense = moneyInput(expenseText);
  const price = moneyInput(priceText);
  const target = percent(targetText);
  if (!(vacancy >= 0 && vacancy <= 100 && expense >= 0 && price > 0 && target > 0 && target <= 100))
    return null;
  const net = (gross: number) => roundCents((gross * (100 - vacancy)) / 100 - expense);
  const before = net(model.base);
  const after = net(model.projected);
  // Le revenu minimal est arrondi au centime supérieur, le prix plafond au centime inférieur.
  const bpTarget = BigInt(Math.round(target * 100));
  const scale = BigInt(10000);
  const cents = (value: number) => BigInt(Math.round(value * 100));
  const required = Number((cents(price) * bpTarget + scale - BigInt(1)) / scale) / 100;
  const maximumPrice = after > 0 ? Number((cents(after) * scale) / bpTarget) / 100 : 0;
  // Respecter les arrondis par bail, même lorsque le seuil se trouve à un centime près.
  function at(bp: number) {
    return net(
      roundCents(
        model.base +
          model.decrease +
          model.lines.reduce((sum, line) => sum + roundCents((line.increase * bp) / 10000), 0),
      ),
    );
  }
  let low = 0,
    high = 10000;
  const best = at(high);
  if (best >= required) {
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (at(middle) >= required) high = middle;
      else low = middle + 1;
    }
  }
  return {
    before,
    after,
    required,
    beforeYield: roundCents((before / price) * 100),
    afterYield: roundCents((after / price) * 100),
    margin: roundCents(after - required),
    maximumPrice,
    minimumShare: best >= required ? low / 100 : null,
    deficit: Math.max(0, roundCents(required - best)),
  };
}
