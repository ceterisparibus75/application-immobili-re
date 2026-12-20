import { prisma } from "@/lib/prisma";

/**
 * Interrupteur « intelligence artificielle » par société (`Society.aiEnabled`,
 * décision de l'utilisateur du 20/12/2026, constat 7 de la revue de sécurité).
 * Désactivé, aucune donnée de la société ne part vers un fournisseur d'IA : la
 * lecture automatique des documents déposés s'arrête aussi. Contrôlé dans
 * `consumeAiQuota` (src/lib/ai-quota.ts), passage obligé de tout appel d'IA.
 */
export const AI_DISABLED_MESSAGE =
  "L'intelligence artificielle est désactivée pour cette société (Paramètres › Intelligence artificielle) : aucune donnée n'a été envoyée.";
export const AI_DISABLED_CODE = "AI_DISABLED";

/** Vrai si l'IA est permise pour la société (société inconnue : refus). */
export async function isSocietyAiEnabled(societyId: string): Promise<boolean> {
  const society = await prisma.society.findUnique({ where: { id: societyId }, select: { aiEnabled: true } });
  return society?.aiEnabled === true;
}
