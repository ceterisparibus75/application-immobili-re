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
  return {
    last: last ? new Date(last) : null,
    score:
      (row.opened ? 10 : 0) +
      Math.round(40 * coverage) +
      (row.downloads ? 15 : 0) +
      (row.contributions ? 15 : 0) +
      (recent ? 20 : 0),
  };
}

type NamedBid = Bid & { email: string };
export function compareAcquisitions(bids: NamedBid[], revision: number) {
  // La décision interne sur la dernière version prime sur les versions antérieures.
  const sorted = bids
    .filter((b) => b.kind === "ACQUISITION" && b.revision === revision)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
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
