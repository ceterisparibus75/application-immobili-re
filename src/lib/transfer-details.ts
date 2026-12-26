import { z } from "zod";

export const palette = {
  lagoon: { name: "Lagon", color: "#126761" },
  navy: { name: "Marine", color: "#1d4070" },
  plum: { name: "Prune", color: "#763661" },
  clay: { name: "Terre cuite", color: "#983f28" },
};
export const presentationSchema = z
  .object({
    color: z.enum(["lagoon", "navy", "plum", "clay"]),
    contact: z.string().trim().email().max(254).optional(),
    showLogo: z.boolean(),
  })
  .strict();

// Chemin de présentation uniquement. Chaque objet Supabase possède toujours une clé aléatoire.
export function validSegment(s: string) {
  return (
    s.length > 0 &&
    s.length <= 200 &&
    s.trim() === s &&
    !s.endsWith(".") &&
    !/[\\/:*?"<>|\p{Cc}\p{Cf}]/u.test(s) &&
    !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(s)
  );
}

export function validDirectory(path: string) {
  const segments = path.split("/");
  return path.length <= 500 && segments.length <= 12 && segments.every(validSegment);
}
export const depositSchema = z
  .object({
    name: z.string().trim().refine(validSegment),
    size: z.number().int().positive().max(2_000_000_000),
    mime: z.string().trim().toLowerCase().max(128),
    directory: z.string().refine(validDirectory).optional(),
  })
  .strict();

type Entry = { name: string; directory?: string | null };
export const relativeName = ({ name, directory }: Entry) => (directory ? directory + "/" + name : name);
export const fileKey = (f: Entry) => relativeName(f).normalize().toLowerCase();
export function hasCollision(files: Entry[]) {
  const all = new Set(files.map(fileKey));
  if (all.size !== files.length) return true;
  return [...all].some((path) =>
    path.split("/").some((_, i, parts) => i > 0 && all.has(parts.slice(0, i).join("/"))),
  );
}

export function proposedCategory(name: string) {
  const text = name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  if (/diagnostic|dpe|amiante|plomb/.test(text)) return "diagnostic";
  if (/plan|surface/.test(text)) return "plan";
  if (/quittance/.test(text)) return "quittance";
  if (/facture/.test(text)) return "facture";
  if (/assurance/.test(text)) return "assurance";
  if (/bail/.test(text)) return "bail";
  return "autre";
}

export const gedCategories = {
  autre: "Autre",
  plan: "Plan",
  diagnostic: "Diagnostic",
  assurance: "Assurance",
  facture: "Facture",
  quittance: "Quittance",
  bail: "Bail",
};
export const gedLimit = 50 * 1024 * 1024;

type UsageRow = {
  status: string;
  expiresAt: Date;
  collection: boolean;
  files: { size: number; documentId: string | null; uploaded: boolean; status: string }[];
};
export function usageFor(rows: UsageRow[], now: number, eurosPerGbMonth: number) {
  const active = rows.filter((r) => r.status !== "REVOKED" && +new Date(r.expiresAt) > now);
  const files = active.flatMap((r) => r.files);
  const sum = (items: UsageRow["files"]) => items.reduce((acc, f) => acc + f.size, 0);
  const stored = sum(files.filter((f) => !f.documentId && f.uploaded));
  return {
    active: active.length,
    received: active.filter((r) => r.collection).length,
    pending: files.filter((f) => f.status === "PENDING" && f.uploaded).length,
    stored,
    total: sum(files),
    monthly: (stored / 1e9) * eurosPerGbMonth,
  };
}

export function usageByClient(
  rows: (UsageRow & { recipients: { email: string; downloads: number }[] })[],
  now: number,
) {
  const clients = new Map<
    string,
    {
      client: string;
      transfers: number;
      collections: number;
      stored: number;
      declared: number;
      requests: number;
    }
  >();
  for (const row of rows) {
    if (row.status === "REVOKED" || +new Date(row.expiresAt) <= now || !row.recipients.length) continue;
    const audience = row.recipients.length;
    const usage = usageFor([row], now, 0);
    row.recipients.forEach(({ email, downloads }, index) => {
      const client = email.toLowerCase().trim();
      const entry = clients.get(client) ?? {
        client,
        transfers: 0,
        collections: 0,
        stored: 0,
        declared: 0,
        requests: 0,
      };
      entry.transfers++;
      entry.collections += Number(row.collection);
      entry.requests += downloads;
      const share = (bytes: number) => Math.floor(bytes / audience) + Number(index < bytes % audience);
      entry.stored += share(usage.stored);
      entry.declared += share(usage.total);
      clients.set(client, entry);
    });
  }
  return [...clients.values()].sort((a, b) => b.stored - a.stored || a.client.localeCompare(b.client));
}
