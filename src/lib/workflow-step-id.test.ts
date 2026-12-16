import { describe, expect, it, vi } from "vitest";
import { nextStepId } from "./workflow-step-id";

describe("identifiant d'étape (revue de A290)", () => {
  it("A290 — sans crypto.randomUUID, deux étapes créées dans la même milliseconde ont des identifiants distincts", () => {
    vi.stubGlobal("crypto", {});
    vi.spyOn(Date, "now").mockReturnValue(1_765_000_000_000);
    const ids = new Set([nextStepId(), nextStepId(), nextStepId()]);
    expect(ids.size).toBe(3);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
});
