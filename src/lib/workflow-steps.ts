import { prisma } from "@/lib/prisma";
import { sendMail } from "@/lib/email";
import { assertUserMemberOfSociety } from "@/lib/society-ownership";
import { consumeEmailQuota } from "@/lib/email-quota";
import {
  stopReasonFrom,
  type StepResult,
  type WorkflowContext,
  type WorkflowStep,
} from "@/lib/workflow-run-progress";

type StepConfig = Record<string, unknown>;

// ─── Résolution de templates simples ─────────────────────────────────────────

function resolveTemplate(template: string, ctx: WorkflowContext): string {
  return template
    .replace(/\{\{societyId\}\}/g, ctx.societyId)
    .replace(/\{\{entityId\}\}/g, ctx.entityId ?? "")
    .replace(/\{\{entityType\}\}/g, ctx.entityType ?? "")
    .replace(/\{\{event\}\}/g, ctx.event ?? "")
    .replace(/\{\{triggeredBy\}\}/g, ctx.triggeredBy ?? "system");
}

// ─── Handlers par type d'étape ────────────────────────────────────────────────

async function handleSendNotification(
  config: StepConfig,
  ctx: WorkflowContext
): Promise<{ output: string }> {
  const title = resolveTemplate(String(config.title ?? "Notification workflow"), ctx);
  const message = resolveTemplate(String(config.message ?? ""), ctx);

  // Récupérer les membres de la société pour diffusion
  const memberships = await prisma.userSociety.findMany({
    where: { societyId: ctx.societyId },
    select: { userId: true },
  });

  const targetUserId = config.targetUserId
    ? String(config.targetUserId)
    : null;

  // Anti-IDOR : un destinataire explicite doit être membre de la société du
  // workflow (sinon un workflow pourrait écrire dans la boîte d'un autre client).
  if (targetUserId) {
    await assertUserMemberOfSociety(ctx.societyId, targetUserId);
  }

  const targets = targetUserId
    ? [{ userId: targetUserId }]
    : memberships;

  for (const m of targets) {
    await prisma.notification.create({
      data: {
        societyId: ctx.societyId,
        userId: m.userId,
        type: "MAINTENANCE_COMPLETED", // type générique pour les notifications workflow
        title: title.slice(0, 255),
        message: message.slice(0, 1000),
        link: config.link ? resolveTemplate(String(config.link), ctx) : null,
      },
    });
  }

  return { output: `${targets.length} notification(s) créée(s)` };
}

async function handleSendEmail(
  config: StepConfig,
  ctx: WorkflowContext
): Promise<{ output: string }> {
  const to = resolveTemplate(String(config.to ?? ""), ctx);
  if (!to || !to.includes("@")) throw new Error("Email destinataire invalide");

  const subject = resolveTemplate(String(config.subject ?? "Notification"), ctx);
  const body = resolveTemplate(String(config.body ?? ""), ctx);

  const emailQuotaError = await consumeEmailQuota(ctx.societyId);
  if (emailQuotaError) throw new Error(emailQuotaError);
  const result = await sendMail(to, subject, body);
  if (!result.success) throw new Error(result.error || "Envoi refusé");
  return { output: `Email envoyé à ${to}` };
}

async function handleWebhook(
  config: StepConfig,
  ctx: WorkflowContext
): Promise<{ output: string }> {
  const url = resolveTemplate(String(config.url ?? ""), ctx);
  if (!url.startsWith("https://")) throw new Error("URL webhook invalide (HTTPS requis)");

  const method = String(config.method ?? "POST").toUpperCase();
  const bodyTemplate = config.body ? resolveTemplate(String(config.body), ctx) : null;

  const res = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: bodyTemplate ?? JSON.stringify({ event: ctx.event, entityId: ctx.entityId }),
    signal: AbortSignal.timeout(10_000), // 10s max
  });

  if (!res.ok) throw new Error(`Webhook HTTP ${res.status}`);
  return { output: `Webhook ${method} ${url} → ${res.status}` };
}

function handleCondition(config: StepConfig, ctx: WorkflowContext): boolean {
  const field = String(config.field ?? "");
  const operator = String(config.operator ?? "eq");
  const expected = config.value;
  const actual = ctx.entityData?.[field];

  switch (operator) {
    case "eq": return actual === expected;
    case "neq": return actual !== expected;
    case "gt": return Number(actual) > Number(expected);
    case "lt": return Number(actual) < Number(expected);
    case "contains": return String(actual).includes(String(expected));
    case "exists": return actual !== undefined && actual !== null;
    default: return false;
  }
}

// ─── Exécuteur principal ──────────────────────────────────────────────────────

export type ExecuteWorkflowStepsOptions = {
  /** Résultats déjà enregistrés (reprise, A290) : les étapes terminées ne sont pas rejouées. */
  previous?: StepResult[];
  /**
   * Écriture de la progression (A290). Appelée AVANT chaque étape (résultat `running`) puis
   * après. Si elle échoue, l'exécution s'arrête aussitôt et l'erreur remonte : avant l'étape,
   * aucun effet n'a eu lieu ; après, l'étape reste `running` en base et la reprise la
   * marquera « à vérifier » au lieu de la rejouer.
   */
  onProgress?: (results: StepResult[]) => Promise<void>;
};

export async function executeWorkflowSteps(
  steps: WorkflowStep[],
  ctx: WorkflowContext,
  options: ExecuteWorkflowStepsOptions = {}
): Promise<StepResult[]> {
  // Une étape « running » héritée n'est jamais reprise ici : la reprise la tranche avant
  // (rejouée si elle est sans effet externe, sinon « à vérifier »).
  const results: StepResult[] = (options.previous ?? []).filter((r) => r.status !== "running");
  const done = new Set(results.map((r) => r.stepId));
  const onProgress = options.onProgress;

  if (!steps.length) return [{ stepId: "workflow", status: "failed", error: "Aucune étape configurée" }];
  let stopReason = stopReasonFrom(results);
  for (const step of steps) {
    if (done.has(step.id)) continue;
    if (stopReason) {
      results.push({ stepId: step.id, status: "skipped", output: stopReason });
      continue;
    }
    const start = Date.now();
    if (onProgress) {
      results.push({ stepId: step.id, status: "running", startedAt: new Date(start).toISOString() });
      await onProgress(results.slice());
      results.pop();
    }
    let result: StepResult;
    try {
      let output = "";
      let conditionMet: boolean | undefined;

      switch (step.type) {
        case "send_notification":
        case "send_reminder": {
          const r = await handleSendNotification(step.config, ctx);
          output = r.output;
          break;
        }
        case "send_email": {
          const r = await handleSendEmail(step.config, ctx);
          output = r.output;
          break;
        }
        case "webhook": {
          const r = await handleWebhook(step.config, ctx);
          output = r.output;
          break;
        }
        case "condition": {
          conditionMet = handleCondition(step.config, ctx);
          if (!conditionMet) stopReason = "Condition précédente non satisfaite";
          output = `Condition ${conditionMet ? "vraie" : "fausse"}`;
          break;
        }
        default:
          throw new Error("Étape non prise en charge : " + step.type);
      }

      result = {
        stepId: step.id,
        status: "success",
        output,
        duration: Date.now() - start,
        ...(conditionMet === undefined ? {} : { conditionMet }),
      };
    } catch (err) {
      stopReason = "Échec de l’étape précédente";
      result = {
        stepId: step.id,
        status: "failed",
        error: err instanceof Error ? err.message : "Erreur inconnue",
        duration: Date.now() - start,
      };
    }
    results.push(result);
    if (onProgress) await onProgress(results.slice());
  }

  return results;
}
