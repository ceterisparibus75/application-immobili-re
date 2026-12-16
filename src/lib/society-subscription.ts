/**
 * Fiche d'abonnement d'une nouvelle société (modèle « un abonnement par propriétaire »,
 * 16/12/2026). Module sans "use server" : partagé par `createSociety` et
 * `createPersonalSociety`.
 */

/** Quota de sociétés atteint au recomptage sous verrou (création simultanée). */
export class SocietyQuotaReachedError extends Error {
  constructor() {
    super("Le nombre de sociétés couvertes par votre formule vient d'être atteint. Passez à la formule supérieure depuis Compte › Abonnement pour créer une nouvelle société.");
    this.name = "SocietyQuotaReachedError";
  }
}

/**
 * - Société couverte tout de suite par l'abonnement du propriétaire : aucun essai
 *   (statut CANCELED, essai marqué consommé) — l'accès vient de la couverture
 *   (`computeOwnerCoverage`). Ainsi un paiement en échec coupe aussi cette société :
 *   aucun essai propre ne la maintient ouverte.
 * - Sinon (première société sans abonnement) : essai implicite de 14 jours.
 */
export function newSocietySubscriptionData(societyId: string, coveredBySubscription: boolean, trialEnd: Date) {
  if (coveredBySubscription) {
    return { societyId, planId: "STARTER" as const, status: "CANCELED" as const, trialUsed: true };
  }
  return {
    societyId,
    planId: "STARTER" as const,
    status: "TRIALING" as const,
    trialStart: new Date(),
    trialEnd,
    trialUsed: true, // Marquer immédiatement pour bloquer un 2ème trial
  };
}
