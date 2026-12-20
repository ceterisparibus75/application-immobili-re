import { expect, it, vi } from "vitest";
import { z } from "zod";
import { boundedBatch, MAX_BATCH_ITEMS } from "./collection-limit";

it("T11 — refuse le lot trop grand avant toute validation unitaire", () => {
  const visit = vi.fn((value: number) => value);
  const schema = boundedBatch(z.array(z.number().transform(visit)).min(1));
  expect(schema.safeParse(new Array(MAX_BATCH_ITEMS + 1).fill(1)).success).toBe(false);
  expect(visit).not.toHaveBeenCalled();
  expect(schema.safeParse([]).success).toBe(false);
  expect(schema.parse([1])).toEqual([1]);
});
