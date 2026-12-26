export type Progress = {
  activated?: string;
  succeeded?: string;
  completed?: string;
  summary?: { examined: number; conflicts: number; remaining: number };
  interrupted?: string;
};
export function incident(
  p: Progress,
  active: boolean,
  total: number,
  now: number,
) {
  if (p.interrupted) return p.interrupted;
  if (!active) return;
  const last = p.succeeded || p.activated;
  if (last && now - Date.parse(last) >= Math.max(1, total) * 2 * 15 * 60000)
    return last;
}
export function displayTime(value?: string) {
  return value
    ? new Date(value).toLocaleString("fr-FR", { timeZone: "Europe/Paris" })
    : "En attente";
}
export const logical = (s: string) => {
  const label = s
    .normalize("NFC")
    .toLowerCase()
    .trim()
    .replace(/_[a-f0-9]{12}_[a-f0-9]{20}\.pdf$/, ".pdf");
  const invoice = label.match(/^([a-z0-9]{2,16}-20\d\d-\d{4,})(?:\W|_|$)/);
  return (
    invoice?.[1] ??
    label
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, " ")
  );
};
export function groupVersions<T extends { file: { name: string } }>(rows: T[]) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = logical(row.file.name);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return [...groups.values()].flatMap((group) =>
    group.map((row, i) => ({ row, index: i + 1, total: group.length })),
  );
}
export const signalKey = (sid: string) => "drive-status:v1:" + sid;
