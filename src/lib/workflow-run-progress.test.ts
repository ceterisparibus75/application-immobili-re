import { describe, expect, it } from "vitest";
import {
  formatParisDateTime,
  stepLabel,
  uniqueStepIds,
  workflowRunPerformedActions,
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

describe("revue de A290 et A303 — libellés, identifiants, actions effectuées", () => {
  it("A290 — libellés français et heure de Paris", () => {
    expect(stepLabel("send_email")).toBe("Courriel");
    expect(stepLabel("webhook")).toBe("Webhook");
    expect(stepLabel("generate_pdf")).toBe("Action inconnue");
    expect(formatParisDateTime("2026-07-01T10:00:00Z")).toBe("01/07/2026 12:00");
    expect(formatParisDateTime(undefined)).toBe("date inconnue");
  });
  it("A290 — identifiants en double rendus uniques de façon stable", () => {
    const steps = [{ id: "a" }, { id: "a" }, { id: "" }];
    expect(uniqueStepIds(steps).map((s) => s.id)).toEqual(["a", "a~2", "etape"]);
    expect(uniqueStepIds(uniqueStepIds(steps)).map((s) => s.id)).toEqual(["a", "a~2", "etape"]);
  });
  it("A303 — une condition seule n'est pas une action effectuée", () => {
    const plan = [{ id: "c", type: "condition" }, { id: "n", type: "send_notification" }];
    expect(workflowRunPerformedActions(plan, [{ stepId: "c", status: "success", conditionMet: false }, { stepId: "n", status: "skipped" }])).toBe(false);
    expect(workflowRunPerformedActions(plan, [{ stepId: "c", status: "success" }, { stepId: "n", status: "success" }])).toBe(true);
  });
});
