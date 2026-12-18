import { prisma } from "@/lib/prisma";
import { env } from "@/lib/env";

/**
 * Contrôles d'accès communs aux « Proprietaire » (groupes de sociétés).
 *
 * Le Proprietaire porte des effets transverses : il donne les pleins droits à
 * son utilisateur propriétaire (`hasModulePermission`) et, via son SIRET, l'exemption de
 * facturation du groupe mandataire. Le rattachement d'une société à un
 * Proprietaire est donc réservé à l'utilisateur qui le possède. (Il ne regroupe
 * plus les abonnements : la couverture suit `Society.ownerId`, voir
 * `src/lib/subscription-coverage.ts`, décision du 16/12/2026.)
 */

/** Normalise un SIRET pour la comparaison (supprime espaces, tirets, points). */
export function normalizeSiret(siret: string | null | undefined): string | null {
  if (!siret) return null;
  const cleaned = siret.replace(/[\s.\-]/g, "");
  return cleaned.length > 0 ? cleaned : null;
}

/** L'utilisateur détient-il le rôle SUPER_ADMIN sur au moins une société ? */
export async function isUserSuperAdmin(userId: string | null | undefined): Promise<boolean> {
  if (!userId) return false;
  const membership = await prisma.userSociety.findFirst({
    where: { userId, role: "SUPER_ADMIN" },
    select: { id: true },
  });
  return Boolean(membership);
}

/** Le SIRET correspond-il à celui du groupe mandataire (`PA_MANDATAIRE_SIRET`) ? */
export function isMandataireSiret(siret: string | null | undefined): boolean {
  const mandataire = normalizeSiret(env.PA_MANDATAIRE_SIRET);
  if (!mandataire) return false;
  return normalizeSiret(siret) === mandataire;
}

/**
 * Vérifie que l'utilisateur peut rattacher une société au Proprietaire donné :
 * il doit en être le propriétaire (Proprietaire.userId), sauf SUPER_ADMIN.
 * Retourne un message d'erreur en français, ou null si le rattachement est permis.
 */
export async function checkProprietaireLinkable(
  userId: string,
  proprietaireId: string
): Promise<string | null> {
  const proprietaire = await prisma.proprietaire.findUnique({
    where: { id: proprietaireId },
    select: { userId: true },
  });
  if (!proprietaire) return "Propriétaire introuvable";
  if (proprietaire.userId === userId) return null;
  if (await isUserSuperAdmin(userId)) return null;
  return "Vous ne pouvez rattacher une société qu'à un propriétaire que vous avez créé";
}
