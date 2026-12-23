import { prisma } from "@/lib/prisma";

/**
 * Cloisonnement entre clients (14/12/2026) : hors super-administrateur, un administrateur ne voit
 * et ne rattache que des utilisateurs déjà membres d'une société qu'il administre. Auparavant la
 * liste exposait les noms et courriels de tous les utilisateurs actifs de la plateforme.
 */
export async function utilisateursVisiblesPourAdmin(adminUserId: string): Promise<Set<string> | "tous"> {
  const adminships = await prisma.userSociety.findMany({
    where: { userId: adminUserId, role: { in: ["SUPER_ADMIN", "ADMIN_SOCIETE"] } },
    select: { societyId: true, role: true },
  });
  if (adminships.some((m) => m.role === "SUPER_ADMIN")) return "tous";
  const membres = await prisma.userSociety.findMany({
    where: { societyId: { in: adminships.map((m) => m.societyId) } },
    select: { userId: true },
  });
  return new Set(membres.map((m) => m.userId));
}
