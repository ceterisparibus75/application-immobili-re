import { annualAmount } from "./lease-periodicity";
import { roundCents } from "./invoice-rounding";
import type { Report } from "./dataroom-diligence-report";

type Rent = Pick<NonNullable<Report["indexation"]>["rows"][number],
  "lease" | "asset" | "annualHT" | "frequency" | "actual" | "recoverableAnnualHT" | "lostAnnualHT">;

function percent(input: string) {
  const clean = input.trim().replace(",", ".");
  return /^\d{1,3}(?:\.\d{1,2})?$/.test(clean) ? Number(clean) : NaN;
}

export function simulateIndexation(rows: Rent[], rateText: string, shareText: string) {
  const rate = percent(rateText);
  const share = percent(shareText);
  if (!(rate >= 0.01 && rate <= 100 && share >= 0 && share <= 100)) return null;
  const lines = rows.flatMap(r => {
    if (r.annualHT === null || r.lostAnnualHT === null || r.recoverableAnnualHT === null) return [];
    const base = roundCents(annualAmount(r.actual, r.frequency));
    const increase = Math.min(Math.max(0, r.annualHT), Math.max(0, r.recoverableAnnualHT));
    const decrease = Math.min(0, r.annualHT);
    const change = roundCents(increase * share / 100 + decrease);
    return [{ lease: r.lease, asset: r.asset, base, increase, decrease, change, excluded: r.lostAnnualHT }];
  }).sort((a,b) => Math.abs(b.change) - Math.abs(a.change));
  if (!lines.length) return null;
  const sum = (key: "base" | "increase" | "decrease" | "change" | "excluded") =>
    roundCents(lines.reduce((acc, item) => acc + item[key], 0));
  const base = sum("base");
  const change = sum("change");
  const projected = roundCents(base + change);
  const scenarios = [-50, 0, 50].flatMap(bp => {
    const yieldBp = Math.round(rate * 100) + bp;
    if (yieldBp < 1 || yieldBp > 10000) return [];
    const value = (rent: number) => roundCents(rent * 10000 / yieldBp);
    const before = value(base);
    const after = value(projected);
    return [{ rate: yieldBp / 100, central: bp === 0, before, after, delta: roundCents(after - before) }];
  });
  return { lines, base, projected, change, increase: sum("increase"), decrease: sum("decrease"), excluded: sum("excluded"), scenarios };
}
