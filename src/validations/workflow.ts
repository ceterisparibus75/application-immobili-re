import { matchesSchedule, WORKFLOW_EVENTS } from "@/lib/workflow-schedule";
import { z } from "zod";
import { boundedBatch } from "@/lib/collection-limit";

const triggerSchema = z.object({
  type: z.enum(["event", "schedule", "manual"]),
  config: z.record(z.unknown()),
}).superRefine(({ type, config }, ctx) => {
  if (type === "schedule" && matchesSchedule(config.cron, new Date()) === null) {
    ctx.addIssue({ code: "custom", message: "Expression cron invalide (5 champs numériques UTC)" });
  }
  if (type === "event" && !WORKFLOW_EVENTS.some((e) => e.value === config.event)) {
    ctx.addIssue({ code: "custom", message: "Événement non pris en charge" });
  }
});

const stepSchema = z.object({
  id: z.string().min(1, "Identifiant d'étape requis"),
  type: z.enum([
    "send_email", "send_notification", "condition", "webhook", "send_reminder",
  ]),
  config: z.record(z.unknown()),
  position: z.object({ x: z.number(), y: z.number() }).optional(),
  connections: boundedBatch(z.array(z.string())).optional(),
});

/**
 * Identifiants d'étape uniques (revue de A290) : la progression d'une exécution suit
 * chaque étape par son identifiant ; deux étapes au même identifiant se confondraient.
 */
const stepsSchema = boundedBatch(z.array(stepSchema).min(1, "Au moins une étape requise")).superRefine((steps, ctx) => {
  const seen = new Set<string>();
  steps.forEach((step, index) => {
    if (seen.has(step.id)) {
      ctx.addIssue({ code: "custom", path: [index, "id"], message: "Chaque étape doit avoir un identifiant unique" });
    }
    seen.add(step.id);
  });
});

export const createWorkflowSchema = z.object({
  name: z.string().min(1, "Nom requis").max(200),
  description: z.string().max(2000).optional(),
  trigger: triggerSchema,
  steps: stepsSchema,
  isActive: z.boolean().default(false),
});

export const updateWorkflowSchema = createWorkflowSchema.partial().extend({
  id: z.string().cuid(),
});

export type WorkflowTrigger = z.infer<typeof triggerSchema>;
export type WorkflowStep = z.infer<typeof stepSchema>;
export type CreateWorkflowInput = z.infer<typeof createWorkflowSchema>;
export type UpdateWorkflowInput = z.infer<typeof updateWorkflowSchema>;
