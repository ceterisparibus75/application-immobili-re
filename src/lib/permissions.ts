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
import { MODULES, MODULE_LABELS, getDefaultPermissions } from "./permissions-shared";

function isPermission(value: unknown): value is Permission {
  return value === "read" || value === "write" || value === "delete";
}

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
export function resolveModulePermissions(
  role: UserRole,
  modulePermissionsJson: unknown
): ModulePermissions {
  if (modulePermissionsJson == null) return getDefaultPermissions(role);
  // Une personnalisation remplace la grille. Ne jamais rétablir les droits
  // du rôle pour une valeur personnalisée incohérente ou un module absent.
  const source = typeof modulePermissionsJson === "object" && !Array.isArray(modulePermissionsJson)
    ? modulePermissionsJson as Record<string, unknown> : {};
  const result = {} as ModulePermissions;
  for (const moduleName of MODULES) {
    const values = source[moduleName];
    result[moduleName] = Array.isArray(values) && values.every(isPermission) ? values : [];
  }
  return result;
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
  const access = await fetchSocietyAccess(userId, societyId);
  return access.kind === "owner" ||
    (access.kind === "member" && permits(access.membership, module, permission));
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

type AccessReader = Pick<typeof prisma, "society" | "userSociety">;

/**
 * Gets the effective permissions for a user in a society.
 * Returns null if user has no membership (and is not owner).
 */
export async function getEffectivePermissions(
  userId: string,
  societyId: string,
  reader: AccessReader = prisma,
): Promise<{ role: UserRole; permissions: ModulePermissions } | null> {
  const access = await fetchSocietyAccess(userId, societyId, reader);
  if (access.kind === "none") return null;
  if (access.kind === "owner") {
    return { role: "ADMIN_SOCIETE", permissions: getDefaultPermissions("ADMIN_SOCIETE") };
  }
  const { role, modulePermissions } = access.membership;
  return { role, permissions: resolveModulePermissions(role, modulePermissions) };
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

export type SocietyPolicy = {
  minRole?: UserRole;
  module: Module;
  permission: Permission;
};

function permits(member: UserSociety, module: Module, permission: Permission): boolean {
  const rights = resolveModulePermissions(member.role, member.modulePermissions)[module];
  return Array.isArray(rights) && rights.includes(permission);
}

/** Affichage des commandes de gestion. Les actions vérifient à nouveau les droits. */
export function canManageModule(
  access: Awaited<ReturnType<typeof requireSocietyAccess>>,
  module: Module,
  permission: "write" | "delete" = "write",
): boolean {
  return hasMinRole(access.role, "GESTIONNAIRE") &&
    resolveModulePermissions(access.role, "modulePermissions" in access ? access.modulePermissions : null)[module].includes(permission);
}

function validId(id: string): boolean {
  return typeof id === "string" && id.length > 0 && id.trim() === id;
}

type SocietyAccessRecord =
  | { kind: "owner" }
  | { kind: "member"; membership: UserSociety }
  | { kind: "none" };

async function fetchSocietyAccess(userId: string, societyId: string, reader: AccessReader = prisma): Promise<SocietyAccessRecord> {
  if (!validId(userId) || !validId(societyId)) return { kind: "none" };
  // Le proprietaire de la societe a toujours acces en tant qu ADMIN_SOCIETE
  // Vérifie ownerId direct OU via Proprietaire entity
  const society = await reader.society.findUnique({
    where: { id: societyId },
    select: { ownerId: true, proprietaire: { select: { userId: true } } },
  });
  if (society?.ownerId === userId || society?.proprietaire?.userId === userId) {
    return { kind: "owner" };
  }

  const membership = await reader.userSociety.findUnique({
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
  const key = JSON.stringify([userId, societyId]);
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
 * puis cumule le seuil de rôle et la permission de module demandés.
 */
export async function requireSocietyAccess(userId: string, societyId: string, requirement: SocietyPolicy) {
  if (!requirement || !MODULES.includes(requirement.module) ||
      !isPermission(requirement.permission)) {
    throw new ForbiddenError();
  }
  return resolveSocietyAccess(userId, societyId, requirement);
}

/** Sélection de société et navigation uniquement. Les opérations utilisent requireSocietyAccess. */
export async function requireSocietyMembership(userId: string, societyId: string, minRole?: UserRole) {
  return resolveSocietyAccess(userId, societyId, minRole);
}

async function resolveSocietyAccess(
  userId: string,
  societyId: string,
  requirement?: UserRole | SocietyPolicy
) {
  if (!validId(userId) || !validId(societyId)) throw new ForbiddenError();
  const access = await loadSocietyAccess(userId, societyId);
  if (access.kind === "none") {
    throw new ForbiddenError("Permissions insuffisantes pour cette action");
  }

  // Le mémo ne conserve que le rattachement. Rejouer chaque décision métier.
  const role: UserRole = access.kind === "owner" ? "ADMIN_SOCIETE" : access.membership.role;
  const policy = typeof requirement === "object" ? requirement : undefined;
  const minRole = typeof requirement === "string" ? requirement : policy?.minRole;
  if (!Object.hasOwn(ROLE_HIERARCHY, role) ||
      (minRole !== undefined && !hasMinRole(role, minRole)) ||
      (policy && access.kind === "member" && !permits(access.membership, policy.module, policy.permission))) {
    throw new ForbiddenError("Permissions insuffisantes pour cette action");
  }
  return access.kind === "owner" ? { userId, societyId, role } : access.membership;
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
    select: { societyId: true, role: true, society: { select: { id: true, name: true } } },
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
