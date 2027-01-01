export type Line = { name: string; method: string; rate: number | null; share: number };
export type Report = {
  group: number; year: number; start: string; end: string;
  building: string; lot: string; company: string; notice: string;
  charges: number; provisions: number; balance: number; lines: Line[] | null;
};

export function cents(value: number) {
  return Math.sign(value) * Math.round((Math.abs(value) + Number.EPSILON) * 100) || 0;
}

export function readLines(details: unknown, labels: Record<string, string>): Line[] | null {
  if (!details || typeof details !== "object" || !("categories" in details) || !Array.isArray(details.categories)) return null;
  const lines: Line[] = [];
  for (const item of details.categories) {
    if (!item || typeof item.categoryName !== "string" || !item.categoryName.trim() || !Number.isFinite(item.tenantShare)) return null;
    const method = typeof item.allocationMethod === "string" && Object.hasOwn(labels, item.allocationMethod)
      ? labels[item.allocationMethod] : "Clé non renseignée";
    lines.push({ name: item.categoryName, method, rate: Number.isFinite(item.allocationRate) ? item.allocationRate : null, share: cents(item.tenantShare) });
  }
  return lines;
}

export const defaults = { query: "", year: "", group: "", sign: "", method: "", order: "desc" };

function fold(value: string) {
  return value.toLocaleLowerCase("fr").normalize("NFD").replace(/\p{M}/gu, "").replace(/œ/g, "oe");
}

export function selectReports(reports: Report[], filters: typeof defaults) {
  const words = fold(filters.query).split(/\s+/).filter(Boolean);
  return reports.filter(r => {
    if (filters.group && String(r.group) !== filters.group) return false;
    if (filters.year && String(r.year) !== filters.year) return false;
    if (filters.sign && String(Math.sign(r.balance)) !== filters.sign) return false;
    if (filters.method && !r.lines?.some(line => line.method === filters.method)) return false;
    const text = fold([r.company, r.building, "lot", r.lot, r.year, ...r.lines?.map(l => l.name) ?? []].join(" "));
    return words.every(w => text.includes(w));
  }).sort((a,b) => (filters.order === "asc" ? a.year - b.year : b.year - a.year)
    || a.building.localeCompare(b.building, "fr") || a.lot.localeCompare(b.lot, "fr", { numeric: true }) || a.group - b.group);
}

export function summary(reports: Report[]) {
  return reports.reduce((s, r) => ({
    charges: s.charges + r.charges, provisions: s.provisions + r.provisions,
    positive: s.positive + Math.max(0, r.balance), credits: s.credits + Math.max(0, -r.balance),
  }), { charges: 0, provisions: 0, positive: 0, credits: 0 });
}

export function priorReport(reports: Report[], current: Report) {
  const prior = reports.filter(r => r.group === current.group && r.year < current.year)
    .sort((a, b) => b.year - a.year)[0];
  return prior && prior.end < current.start ? prior : undefined;
}
