import { z } from "zod";

const line = z.object({
  day: z.string().date(),
  account: z.string().optional(),
  building: z.string().optional(),
  amount: z.number().int().safe(),
  pair: z.string().optional(),
});
export const forecastSchema = z.object({
  accounts: z.array(z.string()),
  unreliable: z.array(z.string()),
  unassigned: z.boolean(),
  base: z.array(line),
  stress: z.array(line),
});
export type Frozen = z.infer<typeof forecastSchema>;
export type History = Record<string, Frozen & { reference: string }>;
