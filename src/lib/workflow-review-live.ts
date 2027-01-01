import { createHash } from "node:crypto";
import { readWorkflowRunProgress } from "./workflow-run-progress";
import { workflowReviewProposal } from "./workflow-review-proposal";

type Run = {
  id: string;
  status: string;
  createdAt: Date;
  completedAt: Date | null;
  stepResults: unknown;
};

export type ReviewQuestion = "review" | "silence" | "retry";

// Bind the rendered card to a user and the exact frozen journal, without
// exposing the run id (which can include event data) or the step configuration.
export function reviewVersion(userId: string, societyId: string, workflowId: string, updatedAt: Date, run: Run) {
  return createHash("sha256").update(JSON.stringify([
    userId, societyId, workflowId, updatedAt, run.id, run.status, run.createdAt, run.completedAt, run.stepResults,
  ])).digest("hex");
}

function timestamp(value: unknown) {
  if (typeof value !== "string") return null;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value ? time : null;
}

export function operationalReview(
  societyId: string, society: string, runs: Run[], question: ReviewQuestion, now: Date,
) {
  const [run, previous] = runs;
  if (!run?.completedAt || !society.trim() || (previous && previous.createdAt >= run.createdAt)) return null;
  const proposal = workflowReviewProposal(societyId, run);
  const journal = readWorkflowRunProgress(run.stepResults);
  if (!proposal || !journal || journal.results.length !== journal.plan.length) return null;
  const first = timestamp(journal.firstStartedAt);
  const step = journal.results[proposal.position - 1];
  const started = timestamp(step?.startedAt);
  if (first === null || started === null || first > started || started > +run.completedAt ||
      +run.completedAt > +now || +run.createdAt > +run.completedAt) return null;
  const seen = new Set<string>();
  for (const [index, item] of journal.plan.entries()) {
    const result = journal.results[index];
    if (typeof item?.id !== "string" || !item.id.trim() || seen.has(item.id) ||
        result?.stepId !== item.id || result.status !== (index < proposal.position - 1 ? "success" :
          index === proposal.position - 1 ? "uncertain" : "skipped") || result.conditionMet === false) return null;
    seen.add(item.id);
  }
  const answer = question === "review" ? "Le résultat de cette étape manque dans le journal."
    : question === "silence" ? "Non. Le silence ne prouve ni remise ni échec."
    : question === "retry" ? "Ne relancez pas cette étape sur ce seul constat. Une nouvelle tentative pourrait créer un doublon."
    : null;
  if (!answer) return null;
  return {
    ...proposal, society, answer, checkedAt: now.toISOString(),
    source: "Journal d’exécution · format v2",
    version: "Version de pièce non établie par ce journal.",
    missing: proposal.channel === "Courriel" ? "Accusé de remise à vérifier." : "Réponse du service destinataire à vérifier.",
  };
}

export type OperationalReview = NonNullable<ReturnType<typeof operationalReview>>;
