import { describe, it, expect } from "vitest";
import { resolveTrialPlan } from "./trial-plan";

describe("resolveTrialPlan", () => {
  it("honore le plan choisi à l'inscription", () => {
    expect(resolveTrialPlan("PRO")).toBe("PRO");
    expect(resolveTrialPlan("ENTERPRISE")).toBe("ENTERPRISE");
    expect(resolveTrialPlan("STARTER")).toBe("STARTER");
  });
  it("retombe sur Starter sans choix ou valeur inconnue", () => {
    expect(resolveTrialPlan(null)).toBe("STARTER");
    expect(resolveTrialPlan(undefined)).toBe("STARTER");
    expect(resolveTrialPlan("pro")).toBe("STARTER");
    expect(resolveTrialPlan("")).toBe("STARTER");
  });
});
