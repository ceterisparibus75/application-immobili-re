/**
 * Fiche d'abonnement d'une nouvelle société et verrou de facturation du propriétaire
 * (modèle « un abonnement par propriétaire », 16/12/2026). Module sans "use server" :
 * partagé par `createSociety`, `createPersonalSociety`, `claimSociety`, l'ouverture d'un
 * abonnement et le changement de formule.
 */
import type { Prisma } from "@/generated/prisma/client";
import type { SocietyLimitCheck } from "@/lib/plan-limits";
import type { CoverageDb } from "@/lib/subscription-coverage";

/** Quota de sociétés atteint au recomptage sous verrou (création simultanée, changement de formule). */
export class SocietyQuotaReachedError extends Error {
  constructor(message?: string) {
    super(message ?? "Le nombre de sociétés couvertes par votre formule vient d'être atteint. Passez à la formule supérieure depuis Compte › Abonnement pour créer une nouvelle société.");
    this.name = "SocietyQuotaReachedError";
  }
}

/**
 * Clé du verrou de facturation d'un propriétaire (relecture R12, point 5) : création ou
 * rattachement de société, ouverture d'un abonnement et changement de formule prennent
 * le MÊME verrou, ils ne peuvent donc pas se croiser (ex. : création d'une 4e société
 * pendant le passage de Pro à Starter).
 */
export function ownerBillingLockKey(ownerId: string): string {
  return `owner-billing:${ownerId}`;
}

/** Verrou consultatif du propriétaire, tenu jusqu'à la fin de la transaction `tx`. */
export async function lockOwnerBilling(tx: Pick<Prisma.TransactionClient, "$executeRaw">, ownerId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${ownerBillingLockKey(ownerId)}))`;
}

/**
 * Place pour une nouvelle société de `userId`, réservée dans la transaction `tx` (fonction
 * commune à `createSociety` et `createPersonalSociety`, relecture R12 point 2) : prend le
 * verrou du propriétaire, puis refait le contrôle du quota (`check`, en pratique
 * `checkSocietyLimit`) AVEC `tx`, donc après toute création, tout rattachement ou tout
 * changement de formule concurrent validé. Lève `SocietyQuotaReachedError` si la place
 * n'existe plus. Le résultat relu décide de la fiche d'abonnement (couverte ou essai).
 */
export async function reserveOwnedSocietySlot(
  tx: Pick<Prisma.TransactionClient, "$executeRaw" | "society">,
  userId: string,
  check: (userId: string, db: CoverageDb) => Promise<SocietyLimitCheck>
): Promise<SocietyLimitCheck> {
  await lockOwnerBilling(tx, userId);
  const fresh = await check(userId, tx);
  if (!fresh?.allowed) throw new SocietyQuotaReachedError(fresh?.message);
  return fresh;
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
