import { z } from "zod";
export const keySchema = z.string().regex(/^[a-f0-9]{64}$/);
export const hints = z
  .object({
    supplierName: z.string().max(150).optional(),
    invoiceNumber: z.string().max(80).optional(),
    invoiceDate: z.string().date().optional(),
    dueDate: z.string().date().optional(),
    amountHT: z.number().nonnegative().max(1e9).optional(),
    amountTTC: z.number().positive().max(1e9).optional(),
    amountVAT: z.number().nonnegative().max(1e9).optional(),
    building: z.string().max(120).optional(),
  })
  .strict();
export const manifest = z.object({
  key: keySchema,
  societyId: z.string().min(1),
  recipient: z.string().min(1).max(200),
  files: z
    .array(
      z.object({
        hash: keySchema,
        fields: hints,
        kind: z.enum(["invoice", "support", "review"]),
      }),
    )
    .min(1)
    .max(20),
});
export const partsSchema = z
  .array(
    z.object({
      name: z.string(),
      hash: keySchema,
      path: z.string(),
      size: z.number(),
      invoiceId: z.string().nullable(),
      result: z.enum(["OPEN", "CORRECTION", "LINKED", "VALIDATED", "EXCLUDED"]),
      target: z.string().optional(),
      kind: z.enum(["invoice", "support", "review"]),
    }),
  )
  .min(1);
export type MailPart = z.infer<typeof partsSchema>[number];
export function finished(part: MailPart) {
  return ["LINKED", "VALIDATED", "EXCLUDED"].includes(part.result);
}
export function commandFor(parts: MailPart[], keep: boolean) {
  if (keep) return "KEEP";
  if (parts.length && parts.every(finished)) return "FILE";
  return parts.some(
    (p) => p.result === "CORRECTION" || (!finished(p) && p.kind === "review"),
  )
    ? "REVIEW"
    : "WAIT";
}
export const mailPolicy = {
  module: "charges",
  permission: "write",
  minRole: "GESTIONNAIRE",
} as const;
export const agentPolicy = { ...mailPolicy, minRole: "ADMIN_SOCIETE" } as const;
