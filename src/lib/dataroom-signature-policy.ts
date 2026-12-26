import { createHash } from "node:crypto";
import { z } from "zod";

export const countersigner = z.object({
  name: z
    .string()
    .trim()
    .min(2)
    .max(85)
    .regex(/^[^\r\n<>]+$/),
  email: z.string().trim().toLowerCase().email().max(254),
});
export const signatureSettings = z
  .object({
    templateId: z.string().uuid(),
    order: z.enum(["parallel", "sequential"]),
    additional: z.array(countersigner).max(3),
    exceptions: z.array(z.string().min(1).max(120)).max(100),
  })
  .refine(
    (v) => new Set(v.additional.map((s) => s.email)).size === v.additional.length,
    "Chaque contresignataire doit être distinct.",
  );
export const docuSignPolicy = signatureSettings.and(z.object({ version: z.string().uuid() }));
export type DocuSignPolicy = z.infer<typeof docuSignPolicy>;
export const digest = (v: string | Uint8Array) => createHash("sha256").update(v).digest("hex");

// Seules les dérogations explicites désactivent DocuSign. Un groupe ajouté reste protégé.
export function signaturePolicy(value: unknown, groupId?: string) {
  if (value == null) return null;
  const parsed = docuSignPolicy.safeParse(value);
  if (!parsed.success || !groupId) return "blocked" as const;
  return parsed.data.exceptions.includes(groupId) ? null : parsed.data;
}
export function agreementRevision(config: DocuSignPolicy, room: string, society: string) {
  return digest(JSON.stringify([config.version, config.templateId, config.additional, config.order, room, society]));
}
export function ceremonyScope(key: string, revision: string) {
  return key + ":ceremony:" + revision;
}
export function completedScope(key: string, revision: string) {
  return key + ":completed:" + revision;
}
