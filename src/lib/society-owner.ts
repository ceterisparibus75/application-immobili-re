import { prisma } from "@/lib/prisma";

/**
 * L'utilisateur est-il le propriétaire (`society.ownerId`) de la société ?
 * Fonction interne sans contrôle d'accès : jamais dans un fichier "use server".
 */
export async function isOwnerOfSociety(userId: string, societyId: string): Promise<boolean> {
  const society = await prisma.society.findFirst({
    where: { id: societyId, ownerId: userId },
    select: { id: true },
  });
  return !!society;
}
