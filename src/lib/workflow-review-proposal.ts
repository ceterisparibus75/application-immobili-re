import { formatParisDateTime, readWorkflowRunProgress } from "./workflow-run-progress";

// Only project a known step from the frozen plan. Never pass context, config,
// messages, raw errors or delivery details to the interactive component.
export function workflowReviewProposal(
  societyId: string,
  run: { status: string; stepResults: unknown },
) {
  if (!societyId || run.status !== "FAILED") return null;
  const journal = readWorkflowRunProgress(run.stepResults);
  if (!journal || journal.context.societyId !== societyId) return null;
  const uncertain = journal.results.filter((r) => r?.status === "uncertain");
  if (uncertain.length !== 1) return null;
  const { stepId, startedAt } = uncertain[0];
  if (typeof stepId !== "string" || !stepId.trim() || typeof startedAt !== "string") return null;
  if (journal.results.some((r) => !r || !["success", "skipped", "uncertain"].includes(r.status))) return null;
  if (journal.results.filter((r) => r.stepId === stepId).length !== 1) return null;
  const matches = journal.plan.filter((s) => s?.id === stepId);
  if (matches.length !== 1) return null;
  const step = matches[0];
  const kind = step.type;
  if (kind !== "send_email" && kind !== "webhook") return null;
  const date = new Date(startedAt);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== startedAt) return null;
  return {
    channel: kind === "send_email" ? "Courriel" : "Appel externe",
    position: journal.plan.indexOf(step) + 1,
    started: formatParisDateTime(date),
    check: kind === "send_email"
      ? "Comparez le destinataire, la référence du message et l’heure avec le journal d’envoi. Un dépôt ne prouve pas la remise."
      : "Comparez la référence de la requête et l’heure avec le journal du service destinataire. Une absence de réponse ne prouve pas un échec.",
  };
}

export type ReviewProposal = NonNullable<ReturnType<typeof workflowReviewProposal>>;
