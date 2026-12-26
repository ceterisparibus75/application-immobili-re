import { roundCents } from "@/lib/invoice-rounding";
import type { Bid } from "./dataroom-invest";

const day = 86400000;
export function engagement(
  row: {
    opened: Date | null;
    total: number;
    viewed: number;
    downloads: number;
    contributions: number;
    lastRequest: Date | null;
  },
  now: Date,
) {
  const last = Math.max(row.opened?.getTime() ?? 0, row.lastRequest?.getTime() ?? 0);
  const recent = last > 0 && last <= +now && +now - last <= 7 * day;
  const coverage = row.total > 0 ? Math.min(1, row.viewed / row.total) : 0;
  const points = {
    ouverture: row.opened ? 10 : 0,
    consultation: Math.round(40 * coverage),
    téléchargement: row.downloads ? 15 : 0,
    dépôt: row.contributions ? 15 : 0,
    récence: recent ? 20 : 0,
  };
  return {
    last: last ? new Date(last) : null,
    points,
    score: Object.values(points).reduce((sum, n) => sum + n, 0),
  };
}

type NamedBid = Bid & { email: string };
export function acquisitionHistory(bids: NamedBid[], revision: number) {
  return bids
    .filter((b): b is Extract<NamedBid, { kind: "ACQUISITION" }> =>
      b.kind === "ACQUISITION" && b.revision === revision)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
}

export function compareAcquisitions(bids: NamedBid[], revision: number) {
  // La décision interne sur la dernière version prime sur les versions antérieures.
  const sorted = acquisitionHistory(bids, revision);
  const seen = new Set<string>();
  const current = sorted.filter((b) => {
    const email = b.email.toLowerCase();
    if (seen.has(email)) return false;
    seen.add(email);
    return b.status !== "DECLINED";
  });
  const highest = Math.max(0, ...current.map((b) => b.amount));
  return current
    .sort((a, b) => b.amount - a.amount)
    .map((b) => ({
      ...b,
      difference: roundCents(highest - b.amount),
    }));
}

export function followUpDue(
  invite: { openedAt: Date | null; revokedAt: Date | null; expiresAt: Date; reminderCount: number },
  days: number,
  now: Date,
) {
  return (
    !!invite.openedAt &&
    !invite.revokedAt &&
    invite.expiresAt > now &&
    invite.reminderCount < 3 &&
    days >= 2 &&
    days <= 30 &&
    +now - +invite.openedAt >= days * day
  );
}

// Repérage purement lexical. Une mention, même négative, mérite une relecture.
export function conditionTopics(conditions: string) {
  const plain = conditions.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  const topics: [string, RegExp][] = [
    ["Financement", /\b(pret|prets|emprunt|financement|banque|credit)\b/],
    ["Urbanisme", /\b(urbanisme|permis|construction|destination|autorisation)\b/],
    ["Occupation", /\b(locataire|locataires|bail|baux|occupation|liberation)\b/],
    ["Expertise", /\b(audit|expertise|diagnostics?|pollution|amiante|travaux)\b/],
    ["Revente", /\b(revente|cession prealable)\b/],
  ];
  return topics.filter(([, pattern]) => pattern.test(plain)).map(([label]) => label);
}

type Target = { floor?: number; days?: number; financing?: string };
export function evaluateAcquisitions(bids: NamedBid[], revision: number, target: Target) {
  const compared = compareAcquisitions(bids, revision);
  const ceiling = compared[0]?.amount ?? 0;
  return compared.flatMap((b) => {
    if (b.kind !== "ACQUISITION") return [];
    const gaps: string[] = [];
    if (target.floor && b.amount < target.floor) gaps.push("Sous le prix cible");
    if (target.days && (!b.closingDays || b.closingDays > target.days))
      gaps.push(b.closingDays ? "Délai dépassé" : "Délai non précisé");
    if (target.financing && b.financing !== target.financing) gaps.push("Financement différent");
    return [
      {
        ...b,
        topics: conditionTopics(b.conditions),
        gaps,
        discount: ceiling ? (100 * b.difference) / ceiling : 0,
      },
    ];
  });
}
