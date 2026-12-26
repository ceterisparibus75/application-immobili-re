import { z } from "zod";
export const presentation = z.object({
  enabledAI: z.boolean(),
  tracking: z.boolean(),
  language: z.enum(["fr", "en"]),
  heading: z.string().trim().max(120),
  intro: z.string().trim().max(800),
  contact: z.union([z.literal(""), z.string().email().max(254)]),
  cover: z.union([
    z.literal(""),
    z
      .string()
      .max(180000)
      .regex(/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/),
  ]),
});
export type Presentation = z.infer<typeof presentation>;
export const defaults: Presentation = {
  enabledAI: false,
  tracking: false,
  language: "fr",
  heading: "",
  intro: "",
  contact: "",
  cover: "",
};
const comment = z.object({
  id: z.string(),
  documentId: z.string(),
  body: z.string(),
  date: z.string(),
  author: z.string(),
  due: z.string(),
  owner: z.string(),
  done: z.boolean(),
});
export const followUp = z
  .object({
    id: z.string().uuid(),
    days: z.number().int().min(2).max(30),
    message: z.string().trim().min(1).max(500),
  })
  .strict();
const config = z.object({
  followUps: z.array(followUp).max(100).default([]),
  presentation,
  comments: z.array(comment),
  revision: z.number().int(),
});
export function readWorkspace(raw: unknown) {
  return config.parse(raw ?? { presentation: defaults, comments: [], revision: 0 });
}
export function participantProgress(total: number, reviewed: number) {
  return total > 0 ? Math.min(100, Math.round((100 * reviewed) / total)) : 0;
}
// Un battement sans continuité ne rajoute jamais une période d'absence.
export function activeSeconds(last: Date | null, now: Date) {
  const delta = last ? Math.floor((+now - +last) / 1000) : 0;
  return delta >= 12 && delta <= 45 ? Math.min(30, delta) : 0;
}
export function dueTasks(items: { done: boolean; due: string; body: string }[], now: Date) {
  return items
    .filter((t) => !t.done)
    .map((t) => ({ ...t, late: !!t.due && t.due < now.toISOString().slice(0, 10) }))
    .sort((a, b) => Number(b.late) - Number(a.late) || (a.due || "9999").localeCompare(b.due || "9999"));
}
const assistantFields = {
  specialist: z.literal("indexation").optional(),
  ids: z
    .array(z.string().min(1).max(128))
    .min(1)
    .max(4)
    .refine((ids) => new Set(ids).size === ids.length),
  question: z.string().trim().min(4).max(900),
  previous: z.array(z.string().trim().min(4).max(900)).max(3).default([]),
  scope: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
};
export const guestOperation = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("load") }),
  z
    .object({
      kind: z.literal("query"),
      ...assistantFields,
      references: z
        .array(
          z
            .object({
              id: z.string().min(1).max(128),
              page: z.number().int().min(1).max(60),
              quote: z.string().trim().min(6).max(240),
            })
            .strict(),
        )
        .max(8)
        .default([]),
    })
    .strict(),
  z.object({ kind: z.literal("rank"), ...assistantFields }).strict(),
  z.object({ kind: z.literal("pulse"), documentId: z.string().min(1).max(128) }),
  z.object({
    kind: z.literal("save"),
    documentId: z.string().min(1).max(128),
    note: z.string().trim().max(3000),
    favorite: z.boolean(),
    reviewed: z.boolean(),
    revision: z.string().datetime().nullable(),
  }),
]);
