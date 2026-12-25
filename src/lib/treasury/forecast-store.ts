import { prisma } from "@/lib/prisma";
import { forecastSchema, type History } from "./forecast";
import { calculate, elapsed, month, shift, type Entity } from "./model";

// Store the two projected bank cash flow schedules, never labels, bank credentials or documents.
// A card hold already reduces available cash but a later bank settlement is still expected.
export function captureForecast(e: Entity, today: string) {
  const start = shift(today, 1),
    end = month(start, 12);
  const base = calculate([e], today, { entity: e.id }, false, false);
  const stress = calculate([e], today, { entity: e.id }, true, false);
  function lines(report: typeof base) {
    const held = report.details
      .filter((r) => r.reserved && r.open && !r.conflict)
      .map((r) => ({ ...r, amount: r.open! }));
    return [...report.future, ...held]
      .filter((r) => r.day >= start && r.day < end)
      .map((r) => ({
        day: r.day,
        amount: r.amount,
        ...(r.account ? { account: r.account } : {}),
        ...(r.building ? { building: r.building } : {}),
        ...(r.kind === "transfer" && "pair" in r && r.pair ? { pair: r.pair } : {}),
      }));
  }
  return forecastSchema.parse({
    accounts: base.accounts.map((a) => a.id),
    unreliable: base.accounts.filter((a) => a.available === null || base.orphaned).map((a) => a.id),
    unassigned: base.unassigned > 0,
    base: lines(base),
    stress: lines(stress),
  });
}

export async function archiveForecast(e: Entity, today: string, now: Date) {
  const data = captureForecast(e, today);
  await prisma.treasuryForecast.createMany({
    data: [{ societyId: e.id, day: today, createdAt: now, data }],
    skipDuplicates: true,
  });
}

export async function previousDay(societyId: string, today: string): Promise<History> {
  const reference = shift(today, -2);
  const row = await prisma.treasuryForecast.findUnique({
    where: { societyId_day: { societyId, day: reference } },
    select: { data: true },
  });
  const data = forecastSchema.safeParse(row?.data).data;
  if (!data) return {};
  const start = shift(today, -1);
  return {
    [start + "/" + today]: {
      ...data,
      reference,
      base: data.base.filter((r) => r.day === start),
      stress: data.stress.filter((r) => r.day === start),
    },
  };
}

export async function loadHistory(societyId: string, today: string): Promise<History> {
  const periods = [
    ...elapsed(today, true),
    ...elapsed(today, false),
    { start: shift(today, -1), end: today },
  ];
  const days = await prisma.treasuryForecast.findMany({
    where: { societyId, day: { gte: shift(month(today, -12), -1), lt: today } },
    orderBy: { day: "asc" },
    select: { day: true },
  });
  const requests = periods.map((p) => {
    const earliest = shift(p.start, -1),
      last = shift(p.end, -1);
    return { ...p, reference: days.find(({ day }) => day >= earliest && day < last)?.day };
  });
  const keys = [...new Set(requests.flatMap((r) => (r.reference ? [r.reference] : [])))];
  if (!keys.length) return {};
  const snapshots = await prisma.treasuryForecast.findMany({
    where: { societyId, day: { in: keys } },
    select: { day: true, data: true },
  });
  const parsed = new Map(snapshots.map((s) => [s.day, forecastSchema.safeParse(s.data).data]));
  const result: History = {};
  for (const { start, end, reference } of requests) {
    if (!reference) continue;
    const saved = parsed.get(reference);
    if (!saved) continue;
    const within = (r: { day: string }) => r.day >= start && r.day < end && r.day > reference;
    result[start + "/" + end] = {
      ...saved,
      reference,
      base: saved.base.filter(within),
      stress: saved.stress.filter(within),
    };
  }
  return result;
}
