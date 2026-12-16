/**
 * Progression enregistrée d'une exécution de workflow (audit A290, 16/12/2026).
 *
 * Module pur (aucun accès base) : partagé par le moteur, la reprise des exécutions
 * interrompues et la page /workflows.
 *
 * `WorkflowRun.stepResults` contient, depuis le 16/12/2026, un objet
 * `{ version: 2, context, plan, results, attempts, firstStartedAt }` écrit dès la
 * réservation de l'exécution, puis avant et après chaque étape :
 * - `context` et `plan` (étapes figées) permettent de reprendre l'exécution à
 *   l'identique, même si le workflow a été modifié entre-temps ;
 * - `results` porte le résultat de chaque étape. Une étape notée `running` a commencé
 *   mais son issue n'a pas été enregistrée : son effet (courriel, webhook, notification)
 *   est incertain. La reprise ne la rejoue jamais : elle la passe `uncertain`
 *   (« à vérifier ») et clôture l'exécution en échec.
 * Les exécutions antérieures gardent un tableau de résultats (lu tel quel).
 */

export type WorkflowContext = {
  societyId: string;
  triggeredBy?: string; // userId ou "system"
  event?: string; // ex: "invoice.created"
  entityType?: string; // ex: "Invoice"
  entityId?: string;
  entityData?: Record<string, unknown>;
};

export type WorkflowStep = {
  id: string;
  type: string;
  config: Record<string, unknown>;
};

export type StepStatus = "success" | "failed" | "skipped" | "running" | "uncertain";

export type StepResult = {
  stepId: string;
  status: StepStatus;
  output?: string;
  error?: string;
  duration?: number;
  /** Condition évaluée : false arrête la suite du workflow. */
  conditionMet?: boolean;
  /** Début de l'étape (ISO), écrit avant tout effet externe. */
  startedAt?: string;
  /**
   * Diffusion (A302) : destinataires déjà servis, clé « étape + destinataire ». Chaque clé est
   * écrite dans la même transaction que la notification correspondante.
   */
  deliveries?: Record<string, "done">;
};

export type WorkflowRunProgress = {
  version: 2;
  context: WorkflowContext;
  plan: WorkflowStep[];
  results: StepResult[];
  /** Nombre de passages (1 = exécution initiale, +1 par reprise). */
  attempts: number;
  /** Début de l'exécution initiale (startedAt sert ensuite de bail de reprise). */
  firstStartedAt: string;
};

/** Étapes sans effet externe, rejouables sans risque si leur issue est inconnue. */
export const REPLAYABLE_STEP_TYPES = new Set(["condition"]);

/**
 * Diffusions suivies destinataire par destinataire (A302) : notification et clé du
 * destinataire écrites dans une même transaction, donc une étape interrompue se reprend
 * pour les seuls destinataires non servis, sans issue incertaine.
 */
export const DELIVERY_STEP_TYPES = new Set(["send_notification", "send_reminder"]);

/** Libellé français d'un type d'étape (messages « À vérifier », historique). */
export const STEP_TYPE_LABELS: Record<string, string> = {
  send_email: "Courriel",
  send_notification: "Notification",
  send_reminder: "Notification de relance",
  webhook: "Webhook",
  condition: "Condition",
};

export function stepLabel(type: string | undefined): string {
  return (type && STEP_TYPE_LABELS[type]) || "Action inconnue";
}

const PARIS_DATE_TIME = new Intl.DateTimeFormat("fr-FR", {
  timeZone: "Europe/Paris",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

/** Date et heure de Paris, « 16/12/2026 03:00 ». */
export function formatParisDateTime(value: Date | string | undefined): string {
  const date = value instanceof Date ? value : new Date(value ?? NaN);
  if (Number.isNaN(date.getTime())) return "date inconnue";
  return PARIS_DATE_TIME.format(date).replace(",", "");
}

/**
 * Identifiants d'étape uniques, de façon stable (même résultat à chaque appel) : un
 * identifiant vide ou déjà vu devient « <id>~<rang> ». Protège les workflows enregistrés
 * avant le contrôle d'unicité du formulaire (src/validations/workflow.ts).
 */
export function uniqueStepIds<T extends { id: string }>(steps: T[]): T[] {
  const seen = new Set<string>();
  return steps.map((step, index) => {
    let id = step.id || "etape";
    if (seen.has(id)) id = `${id}~${index + 1}`;
    while (seen.has(id)) id = `${id}~`;
    seen.add(id);
    return id === step.id ? step : { ...step, id };
  });
}

/** Relance manuelle refusée : une exécution du workflow est RUNNING (revue A302). */
export const RUN_PENDING_MESSAGE =
  "Une exécution est en cours ou interrompue : elle sera reprise automatiquement dans 15 minutes. Ne la relancez pas.";

/** Exécution manuelle interrompue (progression ou diffusion non enregistrée). */
export const RUN_INTERRUPTED_MESSAGE =
  "L’exécution a été interrompue : elle sera reprise automatiquement dans 15 minutes, sans renvoyer ce qui est déjà parti. Ne la relancez pas.";

/** Workflow supprimé avant la réservation de l'exécution manuelle (revue de A316). */
export const RUN_WORKFLOW_DELETED_MESSAGE = "Ce workflow a été supprimé : aucune exécution n’a été lancée.";

/** Workflow supprimé pendant l'exécution manuelle (revue de A316) : rien ne sera repris. */
export const RUN_WORKFLOW_DELETED_DURING_MESSAGE =
  "Le workflow a été supprimé pendant l’exécution : elle est arrêtée et ne sera pas reprise. Les actions déjà faites restent faites.";

/**
 * Exécution manuelle dont les actions sont faites mais dont la clôture n'a pas pu être
 * enregistrée (A316) : ajouté au résultat réel, jamais à la place.
 */
export const RUN_FINALIZATION_PENDING_NOTE =
  "L’enregistrement de la fin de l’exécution sera terminé automatiquement dans 15 minutes, sans refaire les actions. Ne la relancez pas.";

/** Ajoute RUN_FINALIZATION_PENDING_NOTE à un message (ponctuation comprise). */
export function withFinalizationPendingNote(message: string): string {
  const trimmed = message.trim();
  return `${trimmed}${/[.!?]$/.test(trimmed) ? "" : "."} ${RUN_FINALIZATION_PENDING_NOTE}`;
}

/**
 * Message d'une exécution manuelle terminée sans erreur (A303) : succès avec actions,
 * condition évaluée fausse, ou aucune action effectuée. La mention des données absentes
 * (montant, priorité) n'apparaît que pour une automatisation déclenchée par un événement.
 */
export function manualRunMessage(actionsPerformed: boolean, results: StepResult[], triggerType?: string): string {
  if (actionsPerformed) return "Workflow exécuté";
  if (results.some((r) => r.conditionMet === false)) {
    return triggerType === "event"
      ? "Condition non remplie : aucune action effectuée. Une exécution manuelle ne fournit ni montant ni priorité."
      : "Condition non remplie : aucune action effectuée.";
  }
  return "Aucune action effectuée : le workflow ne comporte aucune action exécutable.";
}

/**
 * Au moins une action (autre qu'une condition) a réellement été effectuée (A303) : une
 * exécution « réussie » dont la condition est fausse n'a rien fait.
 */
export function workflowRunPerformedActions(plan: Array<{ id: string; type: string }>, results: StepResult[]): boolean {
  const types = new Map(uniqueStepIds(plan).map((step) => [step.id, step.type]));
  return results.some((r) => r.status === "success" && types.get(r.stepId) !== "condition");
}

/** Préfixe du message d'une exécution clôturée sans certitude sur ses effets. */
export const TO_VERIFY_PREFIX = "À vérifier";

export function newWorkflowRunProgress(
  context: WorkflowContext,
  plan: WorkflowStep[],
  startedAt: Date
): WorkflowRunProgress {
  return { version: 2, context, plan: uniqueStepIds(plan), results: [], attempts: 1, firstStartedAt: startedAt.toISOString() };
}

export function readWorkflowRunProgress(value: unknown): WorkflowRunProgress | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Partial<WorkflowRunProgress>;
  if (v.version !== 2 || !v.context || !Array.isArray(v.plan) || !Array.isArray(v.results)) return null;
  return {
    version: 2,
    context: v.context,
    plan: v.plan,
    results: v.results,
    attempts: typeof v.attempts === "number" ? v.attempts : 1,
    firstStartedAt: typeof v.firstStartedAt === "string" ? v.firstStartedAt : "",
  };
}

/** Résultats par étape, quel que soit le format enregistré (tableau historique ou progression). */
export function workflowRunStepResults(value: unknown): StepResult[] {
  if (Array.isArray(value)) return value.filter((r): r is StepResult => !!r && typeof r === "object");
  return readWorkflowRunProgress(value)?.results ?? [];
}

export function isTerminalStepResult(result: StepResult): boolean {
  return result.status === "success" || result.status === "failed" || result.status === "skipped";
}

/** Raison d'arrêt héritée des étapes déjà traitées (échec, effet incertain ou condition fausse). */
export function stopReasonFrom(results: StepResult[]): string | undefined {
  if (results.some((r) => r.status === "failed")) return "Échec de l’étape précédente";
  if (results.some((r) => r.status === "uncertain")) return "Non exécutée : l’effet de l’étape précédente est à vérifier";
  if (results.some((r) => r.conditionMet === false)) return "Condition précédente non satisfaite";
  return undefined;
}

/** Issue d'une exécution d'après ses résultats : effet incertain > échec > réussite. */
export function workflowRunOutcome(results: StepResult[]): { status: "COMPLETED" | "FAILED"; error?: string } {
  const uncertain = results.find((r) => r.status === "uncertain");
  if (uncertain) return { status: "FAILED", error: uncertain.error ?? `${TO_VERIFY_PREFIX} : effet d’une étape incertain` };
  const failed = results.find((r) => r.status === "failed");
  if (failed) return { status: "FAILED", error: failed.error };
  return { status: "COMPLETED" };
}

/** L'exécution doit être contrôlée à la main (effet d'une étape incertain). */
export function workflowRunNeedsReview(run: { error?: string | null; stepResults?: unknown }): boolean {
  if (run.error?.startsWith(TO_VERIFY_PREFIX)) return true;
  return workflowRunStepResults(run.stepResults).some((r) => r.status === "uncertain");
}
