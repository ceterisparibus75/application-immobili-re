import { z } from "zod";

// Refuser le lot entier avant le parcours et la construction des erreurs par élément.
export const MAX_BATCH_ITEMS = 10_000;

export function boundedBatch<S extends z.ZodTypeAny>(schema: S) {
  return z.custom<z.input<S>>(
    value => !Array.isArray(value) || value.length <= MAX_BATCH_ITEMS,
    { message: "Lot trop volumineux. Répartissez les éléments en lots de 10 000 au maximum." },
  ).pipe(schema);
}
