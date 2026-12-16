// Société de démonstration dédiée : ouverture et suppression (audit A264,
// décision du propriétaire du 17/12/2026).
//
// Ouverture : la société de démonstration de l'utilisateur est retrouvée, ou
// créée avec son affectation d'administrateur dans une transaction (verrou
// consultatif par utilisateur et index unique partiel "ownerId" WHERE isDemo :
// une seule par utilisateur). Les données sont ensuite chargées par
// `createDemoData` (une transaction, A214/A265) si la société est vide — cas de
// la première ouverture, ou reprise après un chargement interrompu. Aucun
// abonnement, aucun essai, aucun appel Stripe.
//
// Suppression : la société de démonstration et toutes ses données, dans une
// transaction, dans l'ordre imposé par les clés étrangères en RESTRICT (Lot →
// Building, Lease → Lot/Tenant, Invoice → Tenant, FixedAsset → Building,
// JournalEntryLine → AccountingAccount, Charge → ChargeCategory) ; le reste
// suit par cascade depuis "Society".

import { prisma } from "@/lib/prisma";
import { demoSocietyName } from "@/lib/demo-society";
import { createDemoData, DemoAlreadyExistsError, type DemoDataResult } from "@/lib/onboarding-demo";

export type OpenDemoSocietyResult = {
  societyId: string;
  /** "creee" : données chargées maintenant ; "existante" : démonstration déjà prête. */
  status: "creee" | "existante";
  data?: DemoDataResult;
};

/** Aucune société de démonstration de l'utilisateur ne porte cet identifiant. */
export class DemoSocietyNotFoundError extends Error {
  constructor() {
    super("Société de démonstration introuvable.");
    this.name = "DemoSocietyNotFoundError";
  }
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: string }).code === "P2002";
}

async function findDemoSociety(userId: string): Promise<{ id: string } | null> {
  return prisma.society.findFirst({ where: { ownerId: userId, isDemo: true }, select: { id: true } });
}

async function createDemoSocietyShell(userId: string): Promise<{ id: string }> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { name: true } });
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`demo-society:${userId}`}))`;
      const existing = await tx.society.findFirst({ where: { ownerId: userId, isDemo: true }, select: { id: true } });
      if (existing) return existing;
      const society = await tx.society.create({
        data: {
          name: demoSocietyName(user?.name),
          legalForm: "SCI",
          addressLine1: "12 rue des Flamboyants",
          city: "Saint-Denis",
          postalCode: "97400",
          country: "France",
          taxRegime: "IR",
          vatRegime: "FRANCHISE",
          ownerId: userId,
          isDemo: true,
        },
        select: { id: true },
      });
      await tx.userSociety.create({ data: { userId, societyId: society.id, role: "ADMIN_SOCIETE" } });
      return society;
    });
  } catch (error) {
    // Course perdue contre une création simultanée (index unique partiel).
    if (isUniqueViolation(error)) {
      const existing = await findDemoSociety(userId);
      if (existing) return existing;
    }
    throw error;
  }
}

/**
 * Ouvre la société de démonstration de l'utilisateur : la crée et y charge les
 * données si besoin. Ne touche jamais à une société réelle.
 */
export async function openDemoSociety(userId: string): Promise<OpenDemoSocietyResult> {
  const demo = (await findDemoSociety(userId)) ?? (await createDemoSocietyShell(userId));

  const buildings = await prisma.building.count({ where: { societyId: demo.id } });
  if (buildings > 0) return { societyId: demo.id, status: "existante" };

  try {
    const data = await createDemoData(demo.id, userId);
    return { societyId: demo.id, status: "creee", data };
  } catch (error) {
    // Chargées entre-temps par un autre onglet : la démonstration est prête.
    if (error instanceof DemoAlreadyExistsError) return { societyId: demo.id, status: "existante" };
    throw error;
  }
}

/** Société réelle à rouvrir après la suppression : celle que l'utilisateur possède, sinon sa première. */
async function findRealSocietyId(userId: string): Promise<string | null> {
  const owned = await prisma.userSociety.findFirst({
    where: { userId, society: { ownerId: userId, isDemo: false } },
    orderBy: { createdAt: "asc" },
    select: { societyId: true },
  });
  if (owned) return owned.societyId;
  const any = await prisma.userSociety.findFirst({
    where: { userId, society: { isDemo: false } },
    orderBy: { createdAt: "asc" },
    select: { societyId: true },
  });
  return any?.societyId ?? null;
}

/**
 * Supprime la société de démonstration de l'utilisateur et toutes ses données.
 * Refuse toute société qui n'est pas SA société de démonstration.
 * Rend la société réelle à rouvrir (ou `null` s'il n'en a aucune).
 */
export async function deleteDemoSociety(
  userId: string,
  societyId: string
): Promise<{ nextSocietyId: string | null }> {
  const demo = await prisma.society.findFirst({
    where: { id: societyId, ownerId: userId, isDemo: true },
    select: { id: true },
  });
  if (!demo) throw new DemoSocietyNotFoundError();

  await prisma.$transaction(
    async (tx) => {
      const where = { societyId: demo.id };
      await tx.fixedAsset.deleteMany({ where });
      await tx.journalEntry.deleteMany({ where });
      await tx.charge.deleteMany({ where });
      await tx.invoice.deleteMany({ where });
      await tx.leaseTenantHistory.deleteMany({ where });
      await tx.lease.deleteMany({ where });
      await tx.lot.deleteMany({ where: { building: { societyId: demo.id } } });
      await tx.building.deleteMany({ where });
      await tx.tenant.deleteMany({ where });
      // Clés en SET NULL : supprimées explicitement pour ne rien laisser d'orphelin.
      await tx.contact.deleteMany({ where });
      await tx.message.deleteMany({ where });
      // Le reste (comptes bancaires et mouvements, paiements, rapprochements,
      // documents, exercices, membres…) suit par cascade.
      await tx.society.delete({ where: { id: demo.id } });
    },
    { timeout: 30_000 }
  );

  return { nextSocietyId: await findRealSocietyId(userId) };
}
