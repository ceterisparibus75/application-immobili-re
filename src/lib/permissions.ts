import { cache } from "react";
import type { UserSociety } from "@/generated/prisma/client";
import { UserRole } from "@/generated/prisma/client";
import { prisma } from "./prisma";

// Re-export shared constants/types (safe for client components)
export {
  MODULES,
  MODULE_LABELS,
  getDefaultPermissions,
  type Module,
  type Permission,
  type ModulePermissions,
} from "./permissions-shared";

import type { Module, Permission, ModulePermissions } from "./permissions-shared";
import { MODULE_LABELS, getDefaultPermissions } from "./permissions-shared";

const ROLE_HIERARCHY: Record<UserRole, number> = {
  SUPER_ADMIN: 50,
  ADMIN_SOCIETE: 40,
  GESTIONNAIRE: 30,
  COMPTABLE: 20,
  LECTURE: 10,
};

/**
 * Resolves effective module permissions for a UserSociety membership.
 * If modulePermissions JSON is set, use it; otherwise derive from role.
 */
function resolveModulePermissions(
  role: UserRole,
  modulePermissionsJson: unknown
): ModulePermissions {
  if (
    modulePermissionsJson &&
    typeof modulePermissionsJson === "object" &&
    !Array.isArray(modulePermissionsJson)
  ) {
    return modulePermissionsJson as ModulePermissions;
  }
  return getDefaultPermissions(role);
}

/**
 * Checks whether a user has a specific permission on a specific module
 * within a society. Owners always have full access.
 */
export async function hasModulePermission(
  userId: string,
  societyId: string,
  module: Module,
  permission: Permission
): Promise<boolean> {
  // Owners always have full access
  const society = await prisma.society.findUnique({
    where: { id: societyId },
    select: { ownerId: true, proprietaire: { select: { userId: true } } },
  });
  if (society?.ownerId === userId || society?.proprietaire?.userId === userId) {
    return true;
  }

  const membership = await prisma.userSociety.findUnique({
    where: { userId_societyId: { userId, societyId } },
  });

  if (!membership) return false;

  const perms = resolveModulePermissions(
    membership.role,
    membership.modulePermissions
  );

  const modulePerms = perms[module];
  if (!modulePerms) return false;

  return modulePerms.includes(permission);
}

/**
 * Requires a specific module permission. Throws ForbiddenError if denied.
 */
export async function requireModulePermission(
  userId: string,
  societyId: string,
  module: Module,
  permission: Permission
): Promise<void> {
  const allowed = await hasModulePermission(userId, societyId, module, permission);
  if (!allowed) {
    throw new ForbiddenError(
      `Accès refusé : permission "${permission}" requise sur le module "${MODULE_LABELS[module]}"`
    );
  }
}

/**
 * Gets the effective permissions for a user in a society.
 * Returns null if user has no membership (and is not owner).
 */
export async function getEffectivePermissions(
  userId: string,
  societyId: string
): Promise<{ role: UserRole; permissions: ModulePermissions } | null> {
  // Check owner
  const society = await prisma.society.findUnique({
    where: { id: societyId },
    select: { ownerId: true, proprietaire: { select: { userId: true } } },
  });
  if (society?.ownerId === userId || society?.proprietaire?.userId === userId) {
    return { role: "ADMIN_SOCIETE", permissions: getDefaultPermissions("ADMIN_SOCIETE") };
  }

  const membership = await prisma.userSociety.findUnique({
    where: { userId_societyId: { userId, societyId } },
  });
  if (!membership) return null;

  const perms = resolveModulePermissions(
    membership.role,
    membership.modulePermissions
  );

  return { role: membership.role, permissions: perms };
}

export class ForbiddenError extends Error {
  constructor(message = "Accès refusé") {
    super(message);
    this.name = "ForbiddenError";
  }
}

export class NotFoundError extends Error {
  constructor(message = "Ressource introuvable") {
    super(message);
    this.name = "NotFoundError";
  }
}

type SocietyAccessRecord =
  | { kind: "owner" }
  | { kind: "member"; membership: UserSociety }
  | { kind: "none" };

async function fetchSocietyAccess(userId: string, societyId: string): Promise<SocietyAccessRecord> {
  // Le proprietaire de la societe a toujours acces en tant qu ADMIN_SOCIETE
  // Vérifie ownerId direct OU via Proprietaire entity
  const society = await prisma.society.findUnique({
    where: { id: societyId },
    select: { ownerId: true, proprietaire: { select: { userId: true } } },
  });
  if (society?.ownerId === userId || society?.proprietaire?.userId === userId) {
    return { kind: "owner" };
  }

  const membership = await prisma.userSociety.findUnique({
    where: {
      userId_societyId: { userId, societyId },
    },
  });
  return membership ? { kind: "member", membership } : { kind: "none" };
}

/**
 * Mémo de la requête en cours (React `cache` : une table par requête serveur,
 * jamais partagée entre requêtes ni entre utilisateurs). Une page qui appelle
 * dix actions faisait dix fois les deux mêmes lectures d'accès, en concurrence
 * pour les cinq connexions du pool Prisma. Hors rendu React (tests, tâches
 * planifiées), `cache` ne mémorise rien : chaque appel relit la base.
 */
const getSocietyAccessMemo = cache(() => new Map<string, Promise<SocietyAccessRecord>>());

function loadSocietyAccess(userId: string, societyId: string): Promise<SocietyAccessRecord> {
  const memo = getSocietyAccessMemo();
  const key = `${userId}:${societyId}`;
  const known = memo.get(key);
  if (known) return known;

  const pending = fetchSocietyAccess(userId, societyId);
  memo.set(key, pending);
  // Seul un accès accordé est réutilisé : un refus (ou une erreur) est relu au
  // prochain appel, pour qu'une adhésion créée plus tôt dans la même requête
  // soit vue immédiatement.
  pending.then(
    (record) => {
      if (record.kind === "none") memo.delete(key);
    },
    () => memo.delete(key)
  );
  return pending;
}

/**
 * Vérifie qu'un utilisateur a accès à une société donnée,
 * et optionnellement qu'il a un rôle minimum.
 */
export async function requireSocietyAccess(
  userId: string,
  societyId: string,
  minRole?: UserRole
) {
  const access = await loadSocietyAccess(userId, societyId);

  if (access.kind === "owner") {
    const ownerRole: UserRole = "ADMIN_SOCIETE";
    if (minRole && ROLE_HIERARCHY[ownerRole] < ROLE_HIERARCHY[minRole]) {
      throw new ForbiddenError("Permissions insuffisantes pour cette action");
    }
    return { userId, societyId, role: ownerRole } as { userId: string; societyId: string; role: UserRole };
  }

  if (access.kind === "none") {
    throw new ForbiddenError("Vous n'avez pas acces a cette societe");
  }

  const { membership } = access;
  if (minRole && ROLE_HIERARCHY[membership.role] < ROLE_HIERARCHY[minRole]) {
    throw new ForbiddenError("Permissions insuffisantes pour cette action");
  }

  return membership;
}

/**
 * Vérifie qu'un utilisateur est SUPER_ADMIN.
 */
export async function requireSuperAdmin(userId: string) {
  const memberships = await prisma.userSociety.findMany({
    where: { userId },
  });

  const isSuperAdmin = memberships.some(
    (m) => m.role === "SUPER_ADMIN"
  );

  if (!isSuperAdmin) {
    throw new ForbiddenError("Accès réservé aux super administrateurs");
  }

  return true;
}

/**
 * Récupère toutes les sociétés accessibles par un utilisateur.
 */
export async function getUserSocieties(userId: string) {
  const memberships = await prisma.userSociety.findMany({
    where: { userId },
    include: { society: true },
    orderBy: { society: { name: "asc" } },
  });

  return memberships;
}

/**
 * Vérifie si le rôle A est >= au rôle B dans la hiérarchie.
 */
export function hasMinRole(role: UserRole, minRole: UserRole): boolean {
  return ROLE_HIERARCHY[role] >= ROLE_HIERARCHY[minRole];
}

/**
 * Liste des permissions par rôle pour l'affichage UI.
 */
export const ROLE_LABELS: Record<UserRole, string> = {
  SUPER_ADMIN: "Super Administrateur",
  ADMIN_SOCIETE: "Administrateur Société",
  GESTIONNAIRE: "Gestionnaire",
  COMPTABLE: "Comptable",
  LECTURE: "Lecture seule",
};
