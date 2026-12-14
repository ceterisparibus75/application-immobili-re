import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/permissions";

/**
 * Contrôles d'appartenance (anti-IDOR) des clés étrangères reçues du client.
 *
 * N'importe quel utilisateur peut créer sa propre société et en être
 * ADMIN_SOCIETE : chaque identifiant transmis par le navigateur (immeuble,
 * lot, bail, locataire, contact…) doit donc être prouvé rattaché à la
 * société contrôlée AVANT toute écriture. Les helpers lèvent une
 * `ForbiddenError` (message en français) que les Server Actions convertissent
 * déjà en `{ success: false, error }`.
 *
 * Un identifiant vide (`undefined`, `null`, `""`) n'est pas contrôlé : il
 * signifie « pas de rattachement ».
 */

type MaybeId = string | null | undefined;

function uniqueIds(ids: readonly MaybeId[] | null | undefined): string[] {
  return [...new Set((ids ?? []).filter((id): id is string => typeof id === "string" && id.length > 0))];
}

function deny(message: string): never {
  throw new ForbiddenError(message);
}

export async function assertBuildingInSociety(societyId: string, buildingId: MaybeId): Promise<void> {
  if (!buildingId) return;
  const count = await prisma.building.count({ where: { id: buildingId, societyId } });
  if (count !== 1) deny("Immeuble introuvable dans cette société");
}

export async function assertLotsInSociety(societyId: string, lotIds: readonly MaybeId[] | null | undefined): Promise<void> {
  const ids = uniqueIds(lotIds);
  if (ids.length === 0) return;
  const count = await prisma.lot.count({ where: { id: { in: ids }, building: { societyId } } });
  if (count !== ids.length) deny("Lot introuvable dans cette société");
}

export async function assertLotInSociety(societyId: string, lotId: MaybeId): Promise<void> {
  await assertLotsInSociety(societyId, [lotId]);
}

export async function assertLeasesInSociety(societyId: string, leaseIds: readonly MaybeId[] | null | undefined): Promise<void> {
  const ids = uniqueIds(leaseIds);
  if (ids.length === 0) return;
  const count = await prisma.lease.count({ where: { id: { in: ids }, societyId } });
  if (count !== ids.length) deny("Bail introuvable dans cette société");
}

export async function assertLeaseInSociety(societyId: string, leaseId: MaybeId): Promise<void> {
  await assertLeasesInSociety(societyId, [leaseId]);
}

export async function assertTenantInSociety(societyId: string, tenantId: MaybeId): Promise<void> {
  if (!tenantId) return;
  const count = await prisma.tenant.count({ where: { id: tenantId, societyId } });
  if (count !== 1) deny("Locataire introuvable dans cette société");
}

export async function assertContactInSociety(societyId: string, contactId: MaybeId): Promise<void> {
  if (!contactId) return;
  const count = await prisma.contact.count({ where: { id: contactId, societyId } });
  if (count !== 1) deny("Contact introuvable dans cette société");
}

export async function assertLeaseTemplateInSociety(societyId: string, leaseTemplateId: MaybeId): Promise<void> {
  if (!leaseTemplateId) return;
  const count = await prisma.leaseTemplate.count({ where: { id: leaseTemplateId, societyId } });
  if (count !== 1) deny("Modèle de bail introuvable dans cette société");
}

export async function assertChargeCategoriesInSociety(
  societyId: string,
  categoryIds: readonly MaybeId[] | null | undefined
): Promise<void> {
  const ids = uniqueIds(categoryIds);
  if (ids.length === 0) return;
  const count = await prisma.chargeCategory.count({
    where: ids.length === 1 ? { id: ids[0], societyId } : { id: { in: ids }, societyId },
  });
  if (count !== ids.length) deny("Catégorie de charge introuvable dans cette société");
}

export async function assertChargeCategoryInSociety(societyId: string, categoryId: MaybeId): Promise<void> {
  await assertChargeCategoriesInSociety(societyId, [categoryId]);
}

export async function assertAccountingAccountInSociety(societyId: string, accountId: MaybeId): Promise<void> {
  if (!accountId) return;
  const count = await prisma.accountingAccount.count({ where: { id: accountId, societyId } });
  if (count !== 1) deny("Compte comptable introuvable dans cette société");
}

/**
 * Vérifie que chaque utilisateur est membre de la société (rattachement
 * `UserSociety`) ou en est le propriétaire.
 */
export async function assertUsersMembersOfSociety(
  societyId: string,
  userIds: readonly MaybeId[] | null | undefined
): Promise<void> {
  const ids = uniqueIds(userIds);
  if (ids.length === 0) return;

  const [memberships, society] = await Promise.all([
    prisma.userSociety.findMany({
      where: { societyId, userId: { in: ids } },
      select: { userId: true },
    }),
    prisma.society.findUnique({
      where: { id: societyId },
      select: { ownerId: true, proprietaire: { select: { userId: true } } },
    }),
  ]);

  const allowed = new Set(memberships.map((m) => m.userId));
  if (society?.ownerId) allowed.add(society.ownerId);
  if (society?.proprietaire?.userId) allowed.add(society.proprietaire.userId);

  if (ids.some((id) => !allowed.has(id))) {
    deny("Utilisateur introuvable dans cette société");
  }
}

export async function assertUserMemberOfSociety(societyId: string, userId: MaybeId): Promise<void> {
  await assertUsersMembersOfSociety(societyId, [userId]);
}
