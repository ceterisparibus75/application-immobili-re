import type { RoomTier } from "./dataroom-plans";

export function transferPlan(tier: RoomTier, cap = process.env.TRANSFERS_CAP_GB) {
  const [gb, maxDays] = tier === "ENTERPRISE" ? [25, 30] : tier === "BUSINESS" ? [10, 14] : [2, 7];
  return { maxBytes: Math.min(gb, [2, 10, 25].includes(Number(cap)) ? Number(cap) : 2) * 1_000_000_000, maxDays };
}
