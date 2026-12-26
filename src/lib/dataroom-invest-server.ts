import { z } from "zod";
import type { DataroomBid } from "@/generated/prisma/client";
import { proposal, stages, summarySchema, type Bid, type Summary } from "./dataroom-invest";
import { blankRules, visionRules } from "./dataroom-vision";

export const publishedSummary = z
  .object({
    summary: summarySchema,
    issuedAt: z.string().datetime(),
    contacts: z
      .array(z.object({ id: z.string(), email: z.string(), groupId: z.string() }))
      .min(1)
      .max(100),
    stage: z.number().int().min(1).max(7),
  })
  .strict();

export function invitationStages(raw: unknown) {
  const rules = visionRules.safeParse(raw ?? blankRules);
  if (!rules.success) return () => 0;
  const levels = new Map<string, number>();
  for (const { invite, stage } of rules.data.stages) if (!levels.has(invite)) levels.set(invite, stage);
  return (id: string) => levels.get(id) ?? 1;
}
export function stageOf(raw: unknown, id: string) {
  return invitationStages(raw)(id);
}

export function sameFigures(a: Summary, b: Summary) {
  const values = (s: Summary) => JSON.stringify({ ...s, at: null, from: null });
  return values(a) === values(b);
}

export function asBid(row: DataroomBid): Bid {
  const fields = proposal.parse(row.terms);
  if (row.kind !== fields.kind || Number(row.amount) !== fields.amount || row.requestId !== fields.requestId)
    throw Error("Offre incohérente.");
  return { ...fields, id: row.id, status: stages.parse(row.status), createdAt: row.createdAt.toISOString() };
}
