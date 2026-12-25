import { shift, calculate, type Entity } from "./model";

export function reserveForecast(e: Entity, today: string, stress: boolean, weekly = false) {
  const report = calculate([e], today, { entity: e.id }, stress, weekly);
  const accounts = e.accounts.map((a) => {
    const account =
      e.accounts.length === 1
        ? report
        : calculate([e], today, { entity: e.id, account: a.id }, stress, weekly);
    return {
      id: a.id,
      name: a.name,
      variance: account.yesterday.gap,
      first: account.alerts[0],
      margin: account.minimumSurplus,
    };
  });
  const uncertain =
    report.initial === null ||
    report.accounts.some((a) => a.warning) ||
    report.unassigned > 0 ||
    report.details.some((r) => r.conflict) ||
    (e.accounts.length > 1 &&
      !e.plan.accounts.some((a) => a.default) &&
      (stress ? e.plan.stress : e.plan.base).shock > 0);
  return {
    variance: report.yesterday.gap,
    overdue: report.deadlines.filter((r) => r.day < today).length,
    upcoming: report.deadlines.filter((r) => r.day >= today && r.day <= shift(today, 7)).length,
    busy: e.busy,
    id: e.id,
    name: e.name,
    convention: e.plan.convention.trim(),
    ceiling: e.plan.ceiling,
    uncertain,
    accounts,
    first: report.alerts[0],
    margin: report.minimumSurplus,
  };
}
export function watchCompany(e: Entity, today: string, weekly = false) {
  return { base: reserveForecast(e, today, false, weekly), stress: reserveForecast(e, today, true, weekly) };
}
export type Watch = ReturnType<typeof watchCompany>;
export function risks(w: Watch) {
  return (["base", "stress"] as const)
    .flatMap((scenario) => {
      const r = w[scenario];
      const alerts = r.first ? [{ scope: "Société", ...r.first, scenario }] : [];
      if (r.accounts.length > 1)
        for (const a of r.accounts)
          if (a.first) alerts.push({ scope: "Compte " + a.name, ...a.first, scenario });
      return alerts;
    })
    .sort((a, b) => a.day.localeCompare(b.day));
}

// Une option est indépendante des autres. La marge de la source doit tenir
// sur chaque journée dans les deux scénarios, y compris au niveau des comptes.
export function optionsFor(target: Watch, sources: Watch[], scenario: "base" | "stress") {
  const t = target[scenario];
  if (t.busy || !t.first || !t.convention || !t.ceiling || target.base.uncertain || target.stress.uncertain)
    return [];
  const gap = t.first.gap;
  return sources
    .flatMap((source) => {
      const b = source.base;
      if (
        b.busy ||
        b.id === t.id ||
        b.convention !== t.convention ||
        !b.ceiling ||
        b.uncertain ||
        source.stress.uncertain
      )
        return [];
      if ([b, source.stress].some((r) => r.accounts.some((a) => a.margin === null || a.margin < 0)))
        return [];
      // Une avance part d’un seul compte qui doit rester au-dessus de sa réserve.
      const capacity = Math.max(
        0,
        ...b.accounts.map((a) =>
          Math.min(a.margin ?? 0, source.stress.accounts.find((x) => x.id === a.id)?.margin ?? 0),
        ),
      );
      const amount = Math.min(gap, capacity, t.ceiling, b.ceiling, b.margin ?? 0, source.stress.margin ?? 0);
      return amount > 0
        ? [{ sourceId: b.id, targetId: t.id, from: b.name, to: t.name, amount, convention: t.convention }]
        : [];
    })
    .sort((a, b) => b.amount - a.amount);
}
