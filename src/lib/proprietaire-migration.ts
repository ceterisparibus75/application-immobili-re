import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";

/**
 * Fiche propriétaire par défaut (audit A286 du 16/12/2026).
 *
 * Crée la fiche `Proprietaire` d'un utilisateur qui n'en a pas (pré-remplie depuis
 * son profil) et y rattache ses sociétés sans propriétaire. Idempotent, et sûr en
 * cas d'accès simultanés (contre-audit A286 : verrou consultatif par utilisateur).
 *
 * Fonction interne SANS `revalidatePath` ni contrôle d'accès : appelable pendant le
 * rendu d'une page serveur (premier accès à `/proprietaire`), où Next.js 16 interdit
 * `revalidatePath` (« revalidatePath can be called in Server Functions and Route
 * Handlers » — node_modules/next/dist/docs/app/api-reference/functions/revalidatePath.md).
 * La page relit ensuite ses données elle-même. L'action `migrateOwnerToProprietaire`
 * (Server Function) l'appelle puis revalide. Hors fichier « use server » : elle ne
 * doit pas devenir appelable depuis le navigateur.
 */
/**
 * Délais de la transaction sous verrou (revue adverse du 16/12/2026). Les valeurs
 * par défaut de Prisma (attente d'une connexion 2 s, durée 5 s) comptent l'attente
 * du verrou consultatif : un second accès simultané attend la fin de la transaction
 * du premier, sur un pool de 5 connexions par instance. 10 s pour obtenir une
 * connexion, 15 s en tout (attente du verrou comprise) ; au-delà, erreur franche
 * plutôt qu'une page bloquée, et le rendu suivant reprend (idempotent).
 */
export const DEFAULT_PROPRIETAIRE_TX_OPTIONS = { maxWait: 10_000, timeout: 15_000 } as const;

export async function ensureOwnerProprietaire(userId: string): Promise<{ proprietaireId: string; created: boolean }> {
  // Chemin courant (fiche existante) : simple lecture, sans verrou ni transaction.
  const existing = await prisma.proprietaire.findFirst({
    where: { userId },
    select: { id: true },
    orderBy: { createdAt: "asc" },
  });
  if (existing) {
    await attachOwnedSocieties(prisma, userId, existing.id);
    return { proprietaireId: existing.id, created: false };
  }

  // Contre-audit A286 : deux rendus simultanés créaient chacun une fiche. Création
  // sérialisée par utilisateur : verrou consultatif transactionnel (libéré à la fin de
  // la transaction), puis présence de la fiche revérifiée sous le verrou. Pas d'index
  // unique : un utilisateur peut avoir plusieurs fiches créées volontairement, et des
  // doublons anciens peuvent exister.
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`proprietaire-default:${userId}`}::text))`;
    const already = await tx.proprietaire.findFirst({
      where: { userId },
      select: { id: true },
      orderBy: { createdAt: "asc" },
    });
    if (already) {
      await attachOwnedSocieties(tx, userId, already.id);
      return { proprietaireId: already.id, created: false };
    }

    const user = await tx.user.findUnique({
      where: { id: userId },
      select: {
        firstName: true, lastName: true, phone: true,
        birthDate: true, birthPlace: true, address: true,
        postalCode: true, ownerCity: true, profession: true, nationality: true,
      },
    });

    const proprietaire = await tx.proprietaire.create({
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
      select: { id: true },
    });
    await attachOwnedSocieties(tx, userId, proprietaire.id);
    return { proprietaireId: proprietaire.id, created: true };
  }, DEFAULT_PROPRIETAIRE_TX_OPTIONS);
}

/** Sociétés rattachées par ownerId mais pas encore à un propriétaire. */
async function attachOwnedSocieties(
  client: Pick<Prisma.TransactionClient, "society">,
  userId: string,
  proprietaireId: string,
): Promise<void> {
  await client.society.updateMany({
    where: { ownerId: userId, proprietaireId: null },
    data: { proprietaireId },
  });
}
