// Contrôle commun avant d'ajouter un membre à une société (dernier lot, 17/12/2026) :
// abonnement actif puis limite d'utilisateurs de l'offre. Partagé par le rattachement
// (`assignUserToSociety`), la création depuis l'administration (`createUser`) et
// l'invitation d'un contact (`inviteContactAsUser`) — même ordre, mêmes messages.
// Sans "use server" : simple fonction serveur importée par les actions.
import { checkSubscriptionActive, checkUserLimit } from "@/lib/plan-limits";

/** Motif du refus, ou `null` si une place peut être occupée dans la société. */
export async function newMemberRefusal(societyId: string): Promise<string | null> {
  const subscription = await checkSubscriptionActive(societyId);
  if (!subscription.active) return subscription.message ?? "L'abonnement de la société n'est pas actif.";
  const users = await checkUserLimit(societyId);
  if (!users.allowed) return users.message ?? "Limite d'utilisateurs de l'offre atteinte.";
  return null;
}
