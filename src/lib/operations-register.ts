import { z } from "zod";

export const recordSchema = z
  .object({
    author: z.enum(["Codex", "Claude", "Mistral", "Équipe"]),
    subject: z.string().trim().min(3).max(140),
    sha: z.string().regex(/^(?:[a-f0-9]{7,40})?$/),
    tests: z.string().trim().min(2).max(240),
    deployment: z.enum([
      "Préparation",
      "Préproduction",
      "Production",
      "Retour arrière",
    ]),
    pending: z.string().trim().max(360),
  })
  .strict();
