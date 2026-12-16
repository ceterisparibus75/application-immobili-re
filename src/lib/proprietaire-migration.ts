import { prisma } from "@/lib/prisma";

/**
 * Fiche propriétaire par défaut (audit A286 du 16/12/2026).
 *
 * Crée la fiche `Proprietaire` d'un utilisateur qui n'en a pas (pré-remplie depuis
 * son profil) et y rattache ses sociétés sans propriétaire. Idempotent.
 *
 * Fonction interne SANS `revalidatePath` ni contrôle d'accès : appelable pendant le
 * rendu d'une page serveur (premier accès à `/proprietaire`), où Next.js 16 interdit
 * `revalidatePath` (« revalidatePath can be called in Server Functions and Route
 * Handlers » — node_modules/next/dist/docs/app/api-reference/functions/revalidatePath.md).
 * La page relit ensuite ses données elle-même. L'action `migrateOwnerToProprietaire`
 * (Server Function) l'appelle puis revalide. Hors fichier « use server » : elle ne
 * doit pas devenir appelable depuis le navigateur.
 */
export async function ensureOwnerProprietaire(userId: string): Promise<{ proprietaireId: string; created: boolean }> {
  let proprietaire = await prisma.proprietaire.findFirst({
    where: { userId },
    select: { id: true },
  });
  let created = false;

  if (!proprietaire) {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        firstName: true, lastName: true, phone: true,
        birthDate: true, birthPlace: true, address: true,
        postalCode: true, ownerCity: true, profession: true, nationality: true,
      },
    });

    proprietaire = await prisma.proprietaire.create({
      data: {
        userId,
        label: user?.firstName && user?.lastName
          ? `${user.firstName} ${user.lastName}`
          : "Mon patrimoine",
        firstName: user?.firstName ?? null,
        lastName: user?.lastName ?? null,
        phone: user?.phone ?? null,
        birthDate: user?.birthDate ?? null,
        birthPlace: user?.birthPlace ?? null,
        address: user?.address ?? null,
        postalCode: user?.postalCode ?? null,
        city: user?.ownerCity ?? null,
        profession: user?.profession ?? null,
        nationality: user?.nationality ?? null,
      },
    });
    created = true;
  }

  // Sociétés rattachées par ownerId mais pas encore à un propriétaire.
  await prisma.society.updateMany({
    where: { ownerId: userId, proprietaireId: null },
    data: { proprietaireId: proprietaire.id },
  });

  return { proprietaireId: proprietaire.id, created };
}
