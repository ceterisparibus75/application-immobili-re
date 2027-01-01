import Decimal from "decimal.js";

export function cents(raw: string, signed = false) {
  const clean = raw.trim().replace(",", ".");
  if (!/^-?\d{1,9}(\.\d{1,2})?$/.test(clean) || (!signed && clean.startsWith("-"))) return NaN;
  return Math.round(Number(clean) * 100);
}

export type Line = { ref: string; before: string; after: string };
const key = (v: string) => v.trim().normalize("NFC").toLowerCase();

export function revisions(lines: Line[]) {
  const seen = new Set<string>();
  const entries = [];
  let delta = 0;
  for (const {ref, before, after} of lines) {
    if (!key(ref) && !before && !after) continue;
    if (!key(ref) || seen.has(key(ref)) || (!before && !after)) return null;
    seen.add(key(ref));
    const change = cents(after || "0", true) - cents(before || "0", true);
    if (!Number.isSafeInteger(change)) return null;
    delta += change;
    entries.push({ref, change, label: !before ? "Ajout" : !after ? "Retrait" : change ? "Modification" : "Inchangée"});
  }
  return { entries, delta };
}

export function remaining(total: number, rows: {ref:string; amount:string}[]) {
  let left = total;
  const seen = new Set<string>();
  for (const row of rows) {
    const id = key(row.ref);
    if (!id && !row.amount) continue;
    if (!id || seen.has(id)) return {error:"Référence absente ou répétée."};
    seen.add(id);
    const value = cents(row.amount);
    if (!(value > 0)) return {error:"Vérifiez les montants positifs."};
    left -= value;
  }
  if (!Number.isSafeInteger(left) || total <= 0) return {error:"Montant initial invalide."};
  if (left < 0) return {error:"Dépassement du montant disponible."};
  return {left};
}

const day = (s:string) => {
  const t = Date.parse(s + "T00:00:00Z");
  return Number.isFinite(t) && new Date(t).toISOString().slice(0,10) === s ? t / 86400000 : NaN;
};

export function occupation(start:string, end:string, entry:string, exit:string) {
  const a = day(start), b = day(end), c = day(entry), d = day(exit || end);
  if (!(a <= c && c <= d && d <= b)) return null;
  return [c-a, d-c+1, b-d];
}

export function indexedRent(rent:string, base:string, next:string, start:string, end:string, effect:string, freeUntil:string) {
  const a = day(start), b = day(end), e = day(effect);
  const from = freeUntil ? Math.max(a, day(freeUntil)+1) : a;
  const amount = cents(rent);
  const index = (s:string) => /^\d{1,6}([.,]\d{1,4})?$/.test(s) ? Number(s.replace(",", ".")) : NaN;
  const i = index(base), j = index(next);
  if (!(amount > 0 && i > 0 && j > 0 && a <= e && e <= b && from >= a)) return null;
  const revised = new Decimal(amount).times(j).div(i).round().toNumber();
  if (!Number.isSafeInteger(revised)) return null;
  const days = b-a+1;
  const priorDays = Math.max(0, e-from);
  const newDays = Math.max(0, b-Math.max(from,e)+1);
  const part = (n:number, d:number) => new Decimal(n).times(d).div(days).round().toNumber();
  return { revised, days, priorDays, newDays, freeDays:days-priorDays-newDays,
    prior:part(amount,priorDays), current:part(revised,newDays) };
}
