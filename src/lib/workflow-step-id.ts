/**
 * Identifiant d'une étape de workflow créée à l'écran. Unique au sein du workflow :
 * la progression d'une exécution (A290) suit chaque étape par son identifiant.
 * Repli sans `crypto.randomUUID` : horodatage + compteur + aléa, jamais deux fois le
 * même identifiant dans la même milliseconde (l'ancien repli `step-<Date.now()>`
 * donnait le même identifiant à la condition et à l'action créées ensemble).
 */
let counter = 0;

export function nextStepId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  counter += 1;
  return `step-${Date.now().toString(36)}-${counter.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
