import { z } from "zod";

export const createDataroomSchema = z.object({
  name: z.string().min(2, "Nom requis (min. 2 caractères)").max(100),
  description: z.string().max(1000, "Description trop longue").optional().nullable(),
  expiresAt: z.string().optional().nullable(),
  password: z.union([z.literal(""), z.string().min(12, "Mot de passe de 12 caractères minimum").max(100).refine(v => new TextEncoder().encode(v).length <= 72 && v.trim().length >= 12, "Utilisez 12 caractères minimum et 72 octets maximum")]).optional().nullable(),
  recipientEmail: z.string().email("Email invalide").optional().nullable(),
  recipientName: z.string().max(100).optional().nullable(),
  purpose: z.string().max(100).optional().nullable(),
  templateKey: z.string().max(100).optional().nullable(),
  accessMode: z.enum(["LINK", "EMAIL_REQUIRED"]).optional(),
  allowDownload: z.boolean().optional(),
  allowPrint: z.boolean().optional(),
  watermarkEnabled: z.boolean().optional(),
  ndaRequired: z.boolean().optional(),
  groups: z.unknown().optional().nullable(),
  checklist: z.unknown().optional().nullable(),
  qnaEnabled: z.boolean().optional(),
  qna: z.unknown().optional().nullable(),
  branding: z.unknown().optional().nullable(),
  reportSettings: z.unknown().optional().nullable(),
});

export const updateDataroomSchema = createDataroomSchema.partial().extend({
  status: z.enum(["BROUILLON", "ACTIF", "ARCHIVE"]).optional(),
});

export type CreateDataroomInput = z.infer<typeof createDataroomSchema>;
export type UpdateDataroomInput = z.infer<typeof updateDataroomSchema>;
