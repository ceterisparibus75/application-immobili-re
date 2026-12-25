import { dailyFeeds } from "./euribor";
import { isDaily, type Daily } from "./index-policy";
import { prisma } from "@/lib/prisma";
import { advanceReport, savedTermsSchema } from "./advance";
import type { Row } from "./model";
import type { Policy } from "./index-policy";
import { download, refresh } from "./indices";

export async function updateIndices(
  evidence: Map<string, Row[]>,
  today: string,
  now: Date,
  dailyOnly = false,
) {
  const active = { isActive: true, isDemo: false };
  const ids = [...evidence.keys()];
  const deals = await prisma.treasuryArbitrage.findMany({
    where: { state: "DONE", source: active, target: active, sourceId: { in: ids }, targetId: { in: ids } },
  });
  const starts = new Map<Policy["series"], string>();
  const daily = new Map<Daily, string>();
  const jobs = deals.flatMap((a) => {
    const saved = savedTermsSchema.safeParse(a.terms).data;
    const code = saved?.variable?.policy?.series;
    if (!saved || !code || !a.terms || (dailyOnly && !isDaily(code))) return [];
    const lender = evidence.get(a.sourceId)!,
      borrower = evidence.get(a.targetId)!;
    const start = borrower.find((r) => r.actual && r.id === a.credit && r.linked === a.id)?.day;
    if (
      !start ||
      start > today ||
      !lender.some((r) => r.actual && r.id === a.debit && r.linked === a.id) ||
      advanceReport(a, saved, lender, borrower, today).settled
    )
      return [];
    const since = code.startsWith("EUR")
      ? String(Number(start.slice(0, 4)) - 1) + "-01-01"
      : new Date(Date.parse(start) - 20 * 86400000).toISOString().slice(0, 10);
    if (isDaily(code)) {
      if (since < (daily.get(code) ?? today)) daily.set(code, since);
    } else if (since < (starts.get(code) ?? today)) starts.set(code, since);
    return [{ companies: [a.sourceId, a.targetId], id: a.id, original: a.terms, saved, code, start }];
  });
  const [spot, feeds] = await Promise.all([
    dailyFeeds(daily, today, now),
    Promise.all(
      [...starts].map(async ([code, start]) => [code, await download(code, start, today)] as const),
    ).then((rows) => new Map(rows)),
  ]);
  let failed = 0;
  for (const job of jobs) {
    try {
      const terms = refresh(
        job.saved,
        job.start,
        today,
        now,
        (isDaily(job.code) ? spot.get(job.code) : feeds.get(job.code)) ?? null,
      );
      // Never overwrite concurrent payments, manual confirmations or another run.
      const changed = terms.variable!.fixings.length - job.saved.variable!.fixings.length;
      const result = await prisma.$transaction(async (db) => {
        const updated = await db.treasuryArbitrage.updateMany({
          where: { id: job.id, state: "DONE", terms: { equals: job.original } },
          data: { terms: savedTermsSchema.parse(terms) },
        });
        if (updated.count && (changed || terms.sync?.issue !== job.saved.sync?.issue)) {
          await db.auditLog.createMany({
            data: job.companies.map((societyId) => ({
              societyId,
              entity: "TreasuryArbitrage",
              entityId: job.id,
              action: "UPDATE" as const,
              details: {
                state: "INDEX_CHECK",
                series: job.code,
                added: changed,
                issue: terms.sync?.issue ?? null,
                today,
              },
            })),
          });
        }
        return updated;
      });
      if (!result.count) failed++;
    } catch {
      failed++;
    }
  }
  return failed;
}
