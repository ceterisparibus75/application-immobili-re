import { describe, expect, it, vi, beforeEach } from "vitest";

const revalidateTag = vi.fn();
let failNext = false;
vi.mock("next/cache", () => ({
  revalidateTag: (...args: unknown[]) => {
    revalidateTag(...args);
    if (failNext) throw new Error("hors requête");
  },
}));

import { revalidateSocietyAnalytics, societyAnalyticsTag } from "./revalidate-analytics";

describe("revalidateSocietyAnalytics", () => {
  beforeEach(() => {
    revalidateTag.mockReset();
    failNext = false;
  });

  it("périme immédiatement l'étiquette des indicateurs de la société", () => {
    revalidateSocietyAnalytics("soc1");
    expect(revalidateTag).toHaveBeenCalledWith("society-soc1-analytics", { expire: 0 });
    expect(societyAnalyticsTag("soc1")).toBe("society-soc1-analytics");
  });

  it("ignore une société absente", () => {
    revalidateSocietyAnalytics(null);
    revalidateSocietyAnalytics(undefined);
    expect(revalidateTag).not.toHaveBeenCalled();
  });

  it("ne fait jamais échouer l'action appelante hors contexte Next", () => {
    failNext = true;
    expect(() => revalidateSocietyAnalytics("soc1")).not.toThrow();
  });
});
