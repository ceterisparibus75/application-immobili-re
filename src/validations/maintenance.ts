import { z } from "zod";

export const MAINTENANCE_NATURES = [
  "ENTRETIEN_COURANT",
  "GROSSE_REPARATION",
  "AMELIORATION",
] as const;

export const createMaintenanceSchema = z.object({
  buildingId: z.string().cuid(),
  contactId: z.string().cuid().optional(),
  lotId: z.string().cuid().optional().nullable(),
  title: z.string().min(2, "Le titre est requis").max(200),
  description: z.string().optional(),
  scheduledAt: z.string().optional().nullable(),
  completedAt: z.string().optional().nullable(),
  cost: z.coerce.number().min(0).optional().nullable(),
  isPaid: z
    .union([z.boolean(), z.string()])
    .transform((v) => v === true || v === "true" || v === "on")
    .default(false),
  notes: z.string().optional(),
  nature: z.enum(MAINTENANCE_NATURES).optional(),
});

export const updateMaintenanceSchema = createMaintenanceSchema.omit({ contactId: true }).partial().extend({
  id: z.string().cuid(),
});

export type CreateMaintenanceInput = z.infer<typeof createMaintenanceSchema>;
export type UpdateMaintenanceInput = z.infer<typeof updateMaintenanceSchema>;
