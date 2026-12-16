import { z } from "zod";
import { REDUCED_NOTICE_REASONS } from "@/lib/lease-exit";

const isoDate = (message: string) =>
  z
    .string()
    .min(1, message)
    .refine((value) => !Number.isNaN(new Date(value).getTime()), "Date invalide");

const reducedReasons = Object.keys(REDUCED_NOTICE_REASONS) as [
  keyof typeof REDUCED_NOTICE_REASONS,
  ...(keyof typeof REDUCED_NOTICE_REASONS)[],
];

export const recordLeaseNoticeSchema = z
  .object({
    leaseId: z.string().cuid(),
    givenBy: z.enum(["LOCATAIRE", "BAILLEUR"]),
    noticeDate: isoDate("La date de réception du congé est requise"),
    reducedNotice: z.boolean().default(false),
    reducedReason: z.enum(reducedReasons).optional().nullable(),
    comment: z.string().max(2000).optional().nullable(),
  })
  .superRefine((data, ctx) => {
    if (data.reducedNotice && !data.reducedReason) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Précisez le motif du préavis réduit" });
    }
  });

export const recordLeaseExitSchema = z.object({
  leaseId: z.string().cuid(),
  exitDate: isoDate("La date de sortie est requise"),
  inventoryConforms: z.boolean(),
  createFinalInvoice: z.boolean().default(true),
});

export const addDepositRetentionSchema = z.object({
  leaseId: z.string().cuid(),
  reason: z.string().trim().min(2, "Indiquez le motif de la retenue").max(500),
  amount: z.coerce.number().positive("Le montant de la retenue doit être positif").max(1_000_000),
});

export const recordDepositRefundSchema = z.object({
  leaseId: z.string().cuid(),
  amount: z.coerce.number().min(0, "Le montant restitué ne peut pas être négatif").max(1_000_000),
  refundedAt: isoDate("La date de restitution est requise"),
  /** Restitution supérieure au reste à restituer, confirmée explicitement (A281). */
  confirmerDepassement: z.boolean().optional(),
});

export type RecordLeaseNoticeInput = z.input<typeof recordLeaseNoticeSchema>;
export type RecordLeaseExitInput = z.input<typeof recordLeaseExitSchema>;
export type AddDepositRetentionInput = z.input<typeof addDepositRetentionSchema>;
export type RecordDepositRefundInput = z.input<typeof recordDepositRefundSchema>;
