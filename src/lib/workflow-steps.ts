import { sendSafeWebhook } from "@/lib/webhooks/delivery";
import { checkWebhookUrlSyntax } from "@/lib/webhooks/url-safety";
import { prisma } from "@/lib/prisma";
import { sendMail } from "@/lib/email";
import { assertUserMemberOfSociety } from "@/lib/society-ownership";
import { consumeEmailQuota } from "@/lib/email-quota";
import { filterRecipientsByPreference } from "@/lib/notification-preferences-server";
import type { Prisma } from "@/generated/prisma/client";
import {
  DELIVERY_STEP_TYPES,
  REPLAYABLE_STEP_TYPES,
  stepLabel,
  stopReasonFrom,
  TO_VERIFY_PREFIX,
  uniqueStepIds,
  type StepResult,
  type WorkflowContext,
  type WorkflowStep,
} from "@/lib/workflow-run-progress";

type StepConfig = Record<string, unknown>;

/** Client utilisable pour l'effet d'une livraison (transaction ou client global). */
export type DeliveryDb = Pick<Prisma.TransactionClient, "notification">;

/**
 * Interruption d'une exécution (A290, A302) : écriture de progression impossible, bail
 * de reprise perdu, ou livraison d'une diffusion non enregistrée. Elle n'est jamais
 * transformée en échec d'étape : elle remonte et laisse l'exécution RUNNING, reprise
 * plus tard sans rien rejouer de ce qui est enregistré.
 */
export class WorkflowInterruption extends Error {
  constructor(message: string, readonly cause?: unknown) {
    super(message);
    this.name = "WorkflowInterruption";
  }
}

/** Livraison à un destinataire d'une diffusion : effet + clé « étape + destinataire » enregistrés ensemble. */
type DeliverFn = (recipient: string, effect: (db: DeliveryDb) => Promise<unknown>) => Promise<void>;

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
  ctx: WorkflowContext,
  delivered: ReadonlySet<string>,
  deliver: DeliverFn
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
  // Déjà servi lors d'un passage précédent : rien à envoyer, pas de nouveau contrôle (un
  // membre parti entre-temps ne doit pas faire échouer une diffusion déjà faite).
  if (targetUserId && !delivered.has(targetUserId)) {
    await assertUserMemberOfSociety(ctx.societyId, targetUserId);
  }

  // Règle unique des préférences (décision du 16/12/2026) : message d'automatisation = alerte
  // obligatoire, aucun destinataire écarté. La rendre désactivable imposerait d'enregistrer
  // le destinataire écarté comme servi (A302), sinon la diffusion resterait incomplète.
  const allowedTargets = new Set(
    await filterRecipientsByPreference(
      (targetUserId ? [targetUserId] : memberships.map((m) => m.userId)),
      "WORKFLOW_MESSAGE",
      "inApp",
    ),
  );
  const targets = (targetUserId
    ? [{ userId: targetUserId }]
    : memberships).filter((m) => allowedTargets.has(m.userId));

  // A302 : chaque destinataire est livré avec sa clé « étape + destinataire » ; un
  // destinataire déjà servi lors d'un passage précédent n'est jamais resservi.
  let created = 0;
  for (const m of targets) {
    if (delivered.has(m.userId)) continue;
    await deliver(m.userId, (db) => db.notification.create({
      data: {
        societyId: ctx.societyId,
        userId: m.userId,
        type: "MAINTENANCE_COMPLETED", // type générique pour les notifications workflow
        title: title.slice(0, 255),
        message: message.slice(0, 1000),
        link: config.link ? resolveTemplate(String(config.link), ctx) : null,
      },
    }));
    created++;
  }
  const already = targets.length - created;
  if (already > 0) {
    return { output: `${created} notification(s) créée(s), ${already} déjà remise(s) lors d’un passage précédent` };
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
  const target = checkWebhookUrlSyntax(url);
  if (!target.ok) throw new Error("URL webhook invalide (HTTPS public requis)");
  const method = String(config.method ?? "POST").toUpperCase();
  if (method !== "GET" && method !== "POST") throw new Error("Méthode webhook refusée");
  const body = config.body ? resolveTemplate(String(config.body), ctx)
    : JSON.stringify({ event: ctx.event, entityId: ctx.entityId });
  const res = await sendSafeWebhook(target.url.href, body, { "Content-Type": "application/json" }, method);
  if (res.status < 200 || res.status >= 300) throw new Error(`Webhook HTTP ${res.status}`);
  return { output: `Webhook ${method} ${target.url.hostname} → ${res.status}` };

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
   * après. Si elle échoue, l'exécution s'arrête aussitôt (WorkflowInterruption) : avant
   * l'étape, aucun effet n'a eu lieu ; après, l'étape reste `running` en base et la reprise
   * la marquera « à vérifier » au lieu de la rejouer.
   */
  onProgress?: (results: StepResult[]) => Promise<void>;
  /**
   * Livraison d'une diffusion (A302) : l'effet (notification) et la progression qui porte
   * la clé du destinataire sont écrits dans UNE transaction. Sans cette option, l'effet est
   * écrit directement (exécution sans suivi).
   */
  onDelivery?: (results: StepResult[], effect: (db: DeliveryDb) => Promise<unknown>) => Promise<void>;
};

function interruption(error: unknown, message: string): WorkflowInterruption {
  if (error instanceof WorkflowInterruption) return error;
  const cause = error instanceof Error ? error.message : String(error);
  return new WorkflowInterruption(`${message} (cause : ${cause})`, error);
}

export async function executeWorkflowSteps(
  rawSteps: WorkflowStep[],
  ctx: WorkflowContext,
  options: ExecuteWorkflowStepsOptions = {}
): Promise<StepResult[]> {
  // Identifiants en double d'un workflow ancien : rendus uniques, de façon stable.
  const steps = uniqueStepIds(rawSteps);
  const stepType = new Map(steps.map((step) => [step.id, step.type]));
  const results: StepResult[] = [];
  // Étape commencée lors d'un passage précédent, issue non enregistrée.
  const interrupted = new Map<string, StepResult>();
  for (const previous of options.previous ?? []) {
    if (previous.status !== "running") {
      results.push(previous);
      continue;
    }
    const type = stepType.get(previous.stepId) ?? "";
    if (DELIVERY_STEP_TYPES.has(type) || REPLAYABLE_STEP_TYPES.has(type)) {
      // Diffusion : reprise des seuls destinataires non servis. Condition : réévaluée.
      interrupted.set(previous.stepId, previous);
    } else {
      // Effet externe incertain (courriel, webhook) : jamais rejoué.
      results.push({
        ...previous,
        status: "uncertain",
        error: previous.error ?? `${TO_VERIFY_PREFIX} : l’action « ${stepLabel(type)} » a commencé sans que son résultat soit enregistré ; elle n’est pas rejouée.`,
      });
    }
  }
  const done = new Set(results.map((r) => r.stepId));
  const { onProgress, onDelivery } = options;

  if (!steps.length) return [{ stepId: "workflow", status: "failed", error: "Aucune étape configurée" }];
  let stopReason = stopReasonFrom(results);
  for (const step of steps) {
    if (done.has(step.id)) continue;
    if (stopReason) {
      results.push({ stepId: step.id, status: "skipped", output: stopReason });
      continue;
    }
    const start = Date.now();
    const resumed = interrupted.get(step.id);
    const deliveries: Record<string, "done"> = { ...(resumed?.deliveries ?? {}) };
    const running = (): StepResult => ({
      stepId: step.id,
      status: "running",
      startedAt: resumed?.startedAt ?? new Date(start).toISOString(),
      ...(Object.keys(deliveries).length ? { deliveries: { ...deliveries } } : {}),
    });
    if (onProgress) {
      try {
        await onProgress([...results, running()]);
      } catch (error) {
        throw interruption(error, "Progression non enregistrée avant l’étape : exécution interrompue");
      }
    }
    const deliver: DeliverFn = async (recipient, effect) => {
      if (!onDelivery) {
        await effect(prisma);
        deliveries[recipient] = "done";
        return;
      }
      const next = { ...running(), deliveries: { ...deliveries, [recipient]: "done" as const } };
      try {
        await onDelivery([...results, next], effect);
      } catch (error) {
        // Ni la notification ni sa clé ne sont enregistrées (même transaction) : le
        // destinataire sera servi à la reprise, les précédents ne le seront pas deux fois.
        throw interruption(error, "Diffusion interrompue : destinataires restants servis à la reprise");
      }
      deliveries[recipient] = "done";
    };
    let result: StepResult;
    try {
      let output = "";
      let conditionMet: boolean | undefined;

      switch (step.type) {
        case "send_notification":
        case "send_reminder": {
          const r = await handleSendNotification(step.config, ctx, new Set(Object.keys(deliveries)), deliver);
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
        ...(Object.keys(deliveries).length ? { deliveries: { ...deliveries } } : {}),
      };
    } catch (err) {
      if (err instanceof WorkflowInterruption) throw err;
      stopReason = "Échec de l’étape précédente";
      result = {
        stepId: step.id,
        status: "failed",
        error: err instanceof Error ? err.message : "Erreur inconnue",
        duration: Date.now() - start,
        ...(Object.keys(deliveries).length ? { deliveries: { ...deliveries } } : {}),
      };
    }
    results.push(result);
    if (onProgress) {
      try {
        await onProgress(results.slice());
      } catch (error) {
        throw interruption(error, "Progression non enregistrée après l’étape : exécution interrompue");
      }
    }
  }

  return results;
}
