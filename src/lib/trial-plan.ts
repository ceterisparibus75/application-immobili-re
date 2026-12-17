/**
 * Plan d'essai choisi à l'inscription (décision du 17/12/2026) :
 * l'essai de 14 jours honore le plan cliqué sur les tarifs
 * (User.trialPlan), consommé une seule fois à la création de la
 * première société. Sans choix enregistré : Starter.
 */
export const TRIAL_PLANS = ["STARTER", "PRO", "ENTERPRISE"] as const;
export type TrialPlan = (typeof TRIAL_PLANS)[number];

export function resolveTrialPlan(value: string | null | undefined): TrialPlan {
  return (TRIAL_PLANS as readonly string[]).includes(value ?? "")
    ? (value as TrialPlan)
    : "STARTER";
}
