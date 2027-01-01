import { compareDivision, occupationAt, type Scenario, type Scope, type Version } from "./model";

// La franchise commence après la vacance. Attribuer le résidu d’arrondi à la
// franchise pour retrouver exactement les encaissements du moteur par bail.
export function firstYear(scope: Scope, data: Scenario) {
  const projection = compareDivision(scope, data);
  let vacancy = 0;
  let free = 0;
  const rents = projection.lines.map((line, i) => {
    const contract = data.contracts[i];
    const afterVacancy = Math.floor((line.annual * Math.max(0, 12 - contract.vacancy) + 6) / 12);
    vacancy += line.annual - afterVacancy;
    free += afterVacancy - line.yearOne;
    return { ...line, vacancy: contract.vacancy, free: contract.free };
  });
  return { ...projection, rents, vacancy, free };
}

export function compareDates(scope: Scope, history: Version[], from: string, to: string) {
  if (!history.length || !from || !to || from >= to)
    throw Error("Choisissez deux dates dans l’ordre chronologique.");
  const first = history[0].data;
  for (const [i, { data }] of history.entries()) {
    if (data.society !== scope.society || data.building !== scope.building ||
      data.grossArea !== first.grossArea || (i > 0 && data.start <= history[i - 1].data.start))
      throw Error("Vérifiez le périmètre et les dates des étapes.");
  }
  function snapshot(day: string) {
    const version = occupationAt(scope, history, day);
    const data = version?.data ?? first;
    const r = firstYear(scope, data);
    // Avant la première étape, seul le maintien hypothétique est connu.
    return {
      day, data, version, available: r.available, keepNet: r.keepNet,
      projection: version ? r : null,
    };
  }
  return [snapshot(from), snapshot(to)] as const;
}

// Décalage identique de chaque prise à bail, en plus de la vacance prévue.
export function vacancyLimit(scope:Scope, data:Scenario, years:number) {
  const r = compareDivision(scope,data);
  if (!Number.isInteger(years) || years < 1 || years > 20) throw new Error("Horizon invalide");
  const months = years*12;
  const delta = (delay:number) => data.contracts.reduce((sum,c) =>
    sum + Math.floor((c.annual*Math.max(0,months-c.free-c.vacancy-delay)+6)/12),0)
    - data.works - years*(data.expenses+r.keepNet);
  const initial = delta(0);
  for (let delay=0;delay<=months;delay++) {
    const gap = delta(delay);
    if (gap<=0) return {initial,delay,gap};
  }
  return {initial,delay:null,gap:delta(months)};
}
