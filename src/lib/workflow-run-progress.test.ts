import { describe, expect, it } from "vitest";
import {
  newWorkflowRunProgress,
  readWorkflowRunProgress,
  stopReasonFrom,
  workflowRunNeedsReview,
  workflowRunOutcome,
  workflowRunStepResults,
} from "./workflow-run-progress";

describe("progression d'une exécution de workflow (A290)", () => {
  it("A290 — lit l'ancien format (tableau) et le nouveau (progression)", () => {
    const legacy = [{ stepId: "a", status: "success" }];
    expect(workflowRunStepResults(legacy)).toEqual(legacy);
    const progress = { ...newWorkflowRunProgress({ societyId: "soc" }, [], new Date("2026-12-16T02:00:00Z")), results: [{ stepId: "b", status: "skipped" as const }] };
    expect(workflowRunStepResults(progress)).toEqual([{ stepId: "b", status: "skipped" }]);
    expect(readWorkflowRunProgress(legacy)).toBeNull();
    expect(readWorkflowRunProgress(null)).toBeNull();
    expect(readWorkflowRunProgress(progress)?.firstStartedAt).toBe("2026-12-16T02:00:00.000Z");
  });

  it("A290 — une étape à l'effet incertain rend l'exécution « à vérifier » et arrête la suite", () => {
    const results = [{ stepId: "mail", status: "uncertain" as const, error: "À vérifier : courriel" }];
    expect(workflowRunOutcome(results)).toEqual({ status: "FAILED", error: "À vérifier : courriel" });
    expect(stopReasonFrom(results)).toMatch(/à vérifier/);
    expect(workflowRunNeedsReview({ error: null, stepResults: results })).toBe(true);
    expect(workflowRunNeedsReview({ error: "Webhook HTTP 500", stepResults: [] })).toBe(false);
    expect(workflowRunOutcome([{ stepId: "x", status: "success" }])).toEqual({ status: "COMPLETED" });
  });
});
