/**
 * Formules proposées sur l'écran Compte › Abonnement (audit externe du 15/12/2026,
 * A304 ; modèle « un abonnement par propriétaire » du 16/12/2026). Règle pure,
 * partagée par la page et ses tests.
 *
 * - Contrat payant en cours sur cette société (société de facturation) : les autres
 *   formules (montée ou rétrogradation) ; la formule actuelle n'est pas reproposée.
 * - Le propriétaire a déjà un abonnement sur une AUTRE de ses sociétés : aucune
 *   formule ne se souscrit ici (un seul abonnement par propriétaire) — le changement
 *   de formule se fait depuis la société de facturation.
 * - Pas de contrat payant (essai implicite, essai expiré, contrat résilié) : TOUTES les
 *   formules se souscrivent, y compris celle inscrite sur la fiche (avant : la formule
 *   de l'essai, Starter, était écartée parce qu'elle était « déjà » inscrite).
 */

export type PlanChoiceId = "STARTER" | "PRO" | "ENTERPRISE";
export type PlanChoiceKind = "souscrire" | "monter" | "retrograder";

export const PLAN_CHOICE_ORDER: Record<PlanChoiceId, number> = { STARTER: 0, PRO: 1, ENTERPRISE: 2 };

export interface PlanChoicesInput {
  currentPlanId: string;
  hasLivePaidSubscription: boolean;
  /** Le propriétaire a déjà un abonnement en cours sur une autre de ses sociétés. */
  ownerHasOtherSubscription?: boolean;
}

export function planChoices(input: PlanChoicesInput): { planId: PlanChoiceId; kind: PlanChoiceKind }[] {
  const all: PlanChoiceId[] = ["STARTER", "PRO", "ENTERPRISE"];
  if (!input.hasLivePaidSubscription) {
    if (input.ownerHasOtherSubscription) return [];
    return all.map((planId) => ({ planId, kind: "souscrire" }));
  }
  const currentRank = PLAN_CHOICE_ORDER[input.currentPlanId as PlanChoiceId] ?? 0;
  return all
    .filter((planId) => planId !== input.currentPlanId)
    .map((planId) => ({ planId, kind: PLAN_CHOICE_ORDER[planId] > currentRank ? "monter" : "retrograder" }));
}

/** Raisons pour lesquelles l'usage actuel ne tient pas dans une formule (lots, utilisateurs). */
export function usageExceedsPlan(
  limits: { lots: number; users: number },
  usage: { lots: number; users: number }
): string[] {
  const reasons: string[] = [];
  if (limits.users !== -1 && usage.users > limits.users) reasons.push(`${usage.users} utilisateurs (limite : ${limits.users})`);
  if (limits.lots !== -1 && usage.lots > limits.lots) reasons.push(`${usage.lots} lots (limite : ${limits.lots})`);
  return reasons;
}
