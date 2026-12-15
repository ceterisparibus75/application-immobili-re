// Cron numérique à cinq champs, en UTC. Lundi = 1, dimanche = 0 ou 7.
function fieldMatches(expression: string, value: number, min: number, max: number) {
  let matches = false;
  for (const part of expression.split(",")) {
    const match = /^(\*|\d+)(?:-(\d+))?(?:\/(\d+))?$/.exec(part);
    if (!match || (match[1] === "*" && match[2])) return null;
    const start = match[1] === "*" ? min : Number(match[1]);
    const end = match[2] ? Number(match[2]) : match[1] === "*" || match[3] ? max : start;
    const step = Number(match[3] ?? 1);
    if (start < min || end > max || start > end || step < 1 || step > max - min + 1) return null;
    const includes = (n: number) => n >= start && n <= end && (n - start) % step === 0;
    matches ||= includes(value) || (max === 7 && value === 0 && includes(7));
  }
  return matches;
}

export function matchesSchedule(expression: unknown, now: Date): boolean | null {
  if (typeof expression !== "string" || expression.length > 200) return null;
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const checks = [
    fieldMatches(fields[0], now.getUTCMinutes(), 0, 59),
    fieldMatches(fields[1], now.getUTCHours(), 0, 23),
    fieldMatches(fields[2], now.getUTCDate(), 1, 31),
    fieldMatches(fields[3], now.getUTCMonth() + 1, 1, 12),
    fieldMatches(fields[4], now.getUTCDay(), 0, 7),
  ];
  if (checks.includes(null)) return null;
  const [minute, hour, day, month, weekday] = checks;
  const either = !fields[2].startsWith("*") && !fields[4].startsWith("*");
  return Boolean(minute && hour && month && (either ? day || weekday : day && weekday));
}

export const WORKFLOW_EVENTS = [
  { value: "invoice.overdue", label: "Facture passée en retard" },
  { value: "ticket.created", label: "Ticket créé par un locataire" },
];
