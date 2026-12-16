"use server";

import {
  getOptionalAuthenticatedActionContext,
  requireAuthenticatedActionContext,
} from "@/lib/action-auth";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { requireSuperAdmin, ForbiddenError } from "@/lib/permissions";
import {
  getOptionalSocietyActionContext,
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import { checkSubscriptionActive, checkUserLimit, getUserSeatLimit } from "@/lib/plan-limits";
import { createAuditLog } from "@/lib/audit";
import { hash, compare } from "bcryptjs";
import { randomBytes } from "crypto";
import {
  createUserSchema,
  assignUserToSocietySchema,
  changePasswordSchema,
  updateModulePermissionsSchema,
  type CreateUserInput,
  type AssignUserToSocietyInput,
  type UpdateModulePermissionsInput,
} from "@/validations/user";
import type { ModulePermissions } from "@/lib/permissions";
import { revalidatePath } from "next/cache";
import { sendNewUserInviteEmail } from "@/lib/email";
import { deliverEmail, type EmailDeliveryOutcome } from "@/lib/email-delivery";
import { env } from "@/lib/env";
import type { ActionResult } from "./society";

/** Durée de validité du lien d'activation envoyé dans l'invitation. */
const INVITATION_TTL_MS = 72 * 60 * 60 * 1000;

/** Refus du plafond d'utilisateurs, levé dans la transaction (tout est annulé). */
class UserSeatLimitError extends Error {}

/** Message d'échec : le compte existe et reste rattaché, l'invitation est à renvoyer (A233). */
function invitationNotSentMessage(name: string, reason: string): string {
  return `Le compte de ${name} est rattaché à la société, mais le courriel d'invitation n'a pas été envoyé (${reason}). L'invitation reste à renvoyer : utilisez « Renvoyer l'invitation » dans la liste des utilisateurs.`;
}

/**
 * Envoie l'invitation (lien de création du mot de passe) et en garde la trace sur les
 * rattachements visés : `invitationSentAt` seulement si la messagerie a accepté le courriel,
 * sinon `invitationError` (invitation « à renvoyer »). Jamais d'exception (`deliverEmail`).
 */
async function sendInvitationAndTrack(params: {
  scope: string;
  userId: string;
  email: string;
  displayName: string;
  resetToken: string;
  societyIds: string[];
  societyName?: string;
}): Promise<EmailDeliveryOutcome> {
  const baseUrl = env.AUTH_URL ?? "http://localhost:3000";
  const resetUrl = `${baseUrl}/reset-password?token=${params.resetToken}`;
  const delivery = await deliverEmail(
    params.scope,
    () =>
      sendNewUserInviteEmail({
        to: params.email,
        name: params.displayName,
        email: params.email,
        resetUrl,
        appUrl: baseUrl,
        ...(params.societyName ? { societyName: params.societyName } : {}),
      }),
    { userId: params.userId, societyIds: params.societyIds },
  );
  if (params.societyIds.length > 0) {
    await prisma.userSociety.updateMany({
      where: { userId: params.userId, societyId: { in: params.societyIds } },
      data: delivery.ok
        ? { invitationSentAt: new Date(), invitationError: null }
        : { invitationError: delivery.error.slice(0, 500) },
    });
  }
  return delivery;
}

/**
 * Crée un utilisateur ET le rattache à la société de l'appelant, en une seule opération
 * (audit Codex du 16/12/2026, A232-A233).
 *
 * - L'appelant doit administrer `societyId` (ADMIN_SOCIETE ou SUPER_ADMIN de CETTE société).
 * - Compte (créé ou retrouvé par son adresse) et rattachement sont écrits dans une même
 *   transaction, sous verrou consultatif du plafond d'utilisateurs de la société : plus de
 *   compte sans société. Rattachement idempotent (upsert, rôle existant conservé) : un nouvel
 *   essai après une panne retrouve le même état et renvoie l'invitation.
 * - L'invitation ne part qu'après un rattachement réussi ; son résultat est contrôlé
 *   (`deliverEmail`) : un refus de la messagerie renvoie une erreur claire et laisse
 *   l'invitation « à renvoyer » (`invitationError`, `invitationSentAt` nul).
 * - Un compte déjà activé (déjà connecté) est seulement rattaché, sans courriel.
 * Le plafond du plan ne s'applique qu'à l'ajout d'un nouveau membre.
 */
export async function createUser(
  input: CreateUserInput
): Promise<ActionResult<{ id: string; alreadyActive?: boolean }>> {
  try {
    const parsed = createUserSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }
    const data = parsed.data;
    const { societyId, role } = data;

    // L'appelant administre la société de rattachement (et non une société quelconque).
    const context = await requireSocietyActionContext(societyId, "ADMIN_SOCIETE");
    if (role === "SUPER_ADMIN") await requireSuperAdmin(context.userId);

    const subCheck = await checkSubscriptionActive(societyId);
    if (!subCheck.active) return { success: false, error: subCheck.message };
    const seatLimit = await getUserSeatLimit(societyId);

    const email = data.email.toLowerCase();
    const displayName = `${data.name}${data.firstName ? " " + data.firstName : ""}`;
    const resetToken = randomBytes(32).toString("hex");
    const resetTokenExpiresAt = new Date(Date.now() + INVITATION_TTL_MS);
    const passwordHash = await hash(randomBytes(16).toString("base64url"), 12);

    let outcome: { userId: string; created: boolean; alreadyActive: boolean; alreadyMember: boolean };
    try {
      outcome = await prisma.$transaction(async (tx) => {
        // Sérialise les ajouts de membres de la société (plafond du plan recompté sous verrou).
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`user-limit:${societyId}`}))`;
        const existing = await tx.user.findUnique({
          where: { email },
          select: { id: true, lastLoginAt: true },
        });
        const membership = existing
          ? await tx.userSociety.findUnique({
              where: { userId_societyId: { userId: existing.id, societyId } },
              select: { id: true },
            })
          : null;

        if (!membership && seatLimit.limited) {
          const count = await tx.userSociety.count({ where: { societyId } });
          if (count >= seatLimit.maxUsers) throw new UserSeatLimitError(seatLimit.message);
        }

        const alreadyActive = !!existing?.lastLoginAt;
        let userId: string;
        if (!existing) {
          const user = await tx.user.create({
            data: {
              email,
              name: data.name,
              firstName: data.firstName || null,
              passwordHash,
              resetToken,
              resetTokenExpiresAt,
            },
            select: { id: true },
          });
          userId = user.id;
        } else {
          userId = existing.id;
          // Compte jamais activé : nouveau lien d'activation (l'ancien devient caduc).
          if (!alreadyActive) {
            await tx.user.update({ where: { id: userId }, data: { resetToken, resetTokenExpiresAt } });
          }
        }

        await tx.userSociety.upsert({
          where: { userId_societyId: { userId, societyId } },
          update: {},
          create: { userId, societyId, role },
        });
        return { userId, created: !existing, alreadyActive, alreadyMember: !!membership };
      });
    } catch (error) {
      if (error instanceof UserSeatLimitError) return { success: false, error: error.message };
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        return {
          success: false,
          error: "Une création est déjà en cours pour cette adresse : réessayez dans un instant.",
        };
      }
      throw error;
    }

    if (outcome.alreadyActive && outcome.alreadyMember) {
      return { success: false, error: "Cet utilisateur est déjà membre de cette société" };
    }

    let delivery: EmailDeliveryOutcome | null = null;
    if (!outcome.alreadyActive) {
      const society = await prisma.society.findUnique({ where: { id: societyId }, select: { name: true } });
      delivery = await sendInvitationAndTrack({
        scope: "createUser",
        userId: outcome.userId,
        email,
        displayName,
        resetToken,
        societyIds: [societyId],
        societyName: society?.name,
      });
    }

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: outcome.alreadyMember ? "UPDATE" : "CREATE",
      entity: "UserSociety",
      entityId: `${outcome.userId}-${societyId}`,
      details: {
        targetUserId: outcome.userId,
        targetEmail: email,
        role,
        source: "create_user",
        accountCreated: outcome.created,
        event: !delivery ? "ATTACHED_ACTIVE_ACCOUNT" : delivery.ok ? "INVITATION_SENT" : "INVITATION_NOT_SENT",
      },
    });

    revalidatePath("/administration/utilisateurs");
    revalidatePath("/compte/utilisateurs");

    if (delivery && !delivery.ok) {
      return { success: false, error: invitationNotSentMessage(displayName, delivery.error) };
    }
    return {
      success: true,
      data: outcome.alreadyActive ? { id: outcome.userId, alreadyActive: true } : { id: outcome.userId },
    };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError || error instanceof ForbiddenError) {
      return { success: false, error: error.message };
    }
    console.error("[createUser]", error);
    return { success: false, error: "Erreur lors de la création de l'utilisateur" };
  }
}

// ── Renvoyer l'invitation à un utilisateur ─────────────────────────────────

/**
 * Renvoie l'invitation d'un compte jamais connecté (A233) : réservé aux comptes membres
 * d'une société que l'appelant administre (anti-IDOR) ; résultat de la messagerie contrôlé,
 * trace sur les rattachements de ces sociétés (`invitationSentAt` / `invitationError`).
 */
export async function resendInvitation(
  userId: string
): Promise<ActionResult> {
  try {
    const context = await requireAuthenticatedActionContext();

    const adminships = await prisma.userSociety.findMany({
      where: { userId: context.userId, role: { in: ["SUPER_ADMIN", "ADMIN_SOCIETE"] } },
      select: { societyId: true, role: true },
    });
    if (adminships.length === 0) {
      return { success: false, error: "Droits insuffisants" };
    }

    // Visibilité stricte : le compte doit être membre d'une société administrée par l'appelant.
    const visibles = await utilisateursVisiblesPourAdmin(context.userId);
    if (visibles !== "tous" && !visibles.has(userId)) {
      return { success: false, error: "Utilisateur introuvable" };
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, name: true, firstName: true, lastLoginAt: true },
    });
    if (!user) return { success: false, error: "Utilisateur introuvable" };

    // Pas de renvoi si l'utilisateur s'est déjà connecté
    if (user.lastLoginAt) {
      return { success: false, error: "Cet utilisateur a déjà activé son compte" };
    }

    const resetToken = randomBytes(32).toString("hex");
    await prisma.user.update({
      where: { id: userId },
      data: { resetToken, resetTokenExpiresAt: new Date(Date.now() + INVITATION_TTL_MS) },
    });

    const displayName = `${user.name ?? ""}${user.firstName ? " " + user.firstName : ""}`.trim() || user.email;
    const delivery = await sendInvitationAndTrack({
      scope: "resendInvitation",
      userId,
      email: user.email,
      displayName,
      resetToken,
      societyIds: adminships.map((m) => m.societyId),
    });

    revalidatePath("/compte/utilisateurs");
    revalidatePath("/administration/utilisateurs");
    if (!delivery.ok) {
      return {
        success: false,
        error: `Le courriel d'invitation n'a pas été envoyé (${delivery.error}). L'invitation reste à renvoyer.`,
      };
    }
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) {
      return { success: false, error: error.message };
    }
    console.error("[resendInvitation]", error);
    return { success: false, error: "Erreur lors du renvoi de l'invitation" };
  }
}

/**
 * Cloisonnement entre clients (14/12/2026) : hors super-administrateur, un administrateur ne voit
 * et ne rattache que des utilisateurs déjà membres d'une société qu'il administre. Auparavant la
 * liste exposait les noms et courriels de tous les utilisateurs actifs de la plateforme.
 */
async function utilisateursVisiblesPourAdmin(adminUserId: string): Promise<Set<string> | "tous"> {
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

export async function assignUserToSociety(
  input: AssignUserToSocietyInput
): Promise<ActionResult> {
  try {
    const parsed = assignUserToSocietySchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }

    const { userId, societyId, role } = parsed.data;

    // Seuls ADMIN_SOCIETE+ peuvent assigner des utilisateurs
    const context = await requireSocietyActionContext(societyId, "ADMIN_SOCIETE");

    // Vérifier abonnement actif (le plafond d'utilisateurs est contrôlé plus bas, pour un ajout seulement)
    const subCheck = await checkSubscriptionActive(societyId);
    if (!subCheck.active) return { success: false, error: subCheck.message };

    // Un ADMIN_SOCIETE ne peut pas créer de SUPER_ADMIN
    if (role === "SUPER_ADMIN") {
      await requireSuperAdmin(context.userId);
    }

    // Seuls des utilisateurs déjà membres d'une société administrée par l'appelant (hors super-admin)
    const visibles = await utilisateursVisiblesPourAdmin(context.userId);
    if (visibles !== "tous" && !visibles.has(userId)) {
      return { success: false, error: "Utilisateur introuvable" };
    }

    const [existingMembership, targetUser] = await Promise.all([
      prisma.userSociety.findUnique({
        where: {
          userId_societyId: { userId, societyId },
        },
        select: { id: true, role: true },
      }),
      prisma.user.findUnique({
        where: { id: userId },
        select: { email: true, name: true, firstName: true },
      }),
    ]);

    // Le rôle d'un super-administrateur ne se modifie que par un super-administrateur
    if (existingMembership?.role === "SUPER_ADMIN") {
      await requireSuperAdmin(context.userId);
    }

    // Plafond du plan : seulement pour un nouveau membre (A234). Changer le rôle d'un membre
    // n'ajoute personne et reste possible quand le plafond est atteint.
    if (!existingMembership) {
      const userCheck = await checkUserLimit(societyId);
      if (!userCheck.allowed) return { success: false, error: userCheck.message };
    }

    await prisma.userSociety.upsert({
      where: {
        userId_societyId: { userId, societyId },
      },
      create: { userId, societyId, role },
      update: { role },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: existingMembership ? "UPDATE" : "CREATE",
      entity: "UserSociety",
      entityId: `${userId}-${societyId}`,
      details: {
        targetUserId: userId,
        targetEmail: targetUser?.email,
        targetName: [targetUser?.firstName, targetUser?.name].filter(Boolean).join(" ") || undefined,
        previousRole: existingMembership?.role,
        role,
      },
    });

    revalidatePath("/administration/utilisateurs");

    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) {
      return { success: false, error: error.message };
    }
    if (error instanceof ForbiddenError) {
      return { success: false, error: error.message };
    }
    console.error("[assignUserToSociety]", error);
    return { success: false, error: "Erreur lors de l'assignation" };
  }
}

export async function removeUserFromSociety(
  userId: string,
  societyId: string
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, "ADMIN_SOCIETE");

    // Empêcher de se retirer soi-même
    if (userId === context.userId) {
      return { success: false, error: "Vous ne pouvez pas vous retirer vous-même" };
    }

    // Un super-administrateur ne se retire que par un super-administrateur
    const cible = await prisma.userSociety.findUnique({
      where: { userId_societyId: { userId, societyId } },
      select: { role: true },
    });
    if (!cible) return { success: false, error: "Utilisateur non membre de cette société" };
    if (cible.role === "SUPER_ADMIN") {
      await requireSuperAdmin(context.userId);
    }

    await prisma.userSociety.delete({
      where: {
        userId_societyId: { userId, societyId },
      },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "DELETE",
      entity: "UserSociety",
      entityId: `${userId}-${societyId}`,
      details: { removedUserId: userId },
    });

    revalidatePath("/administration/utilisateurs");

    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) {
      return { success: false, error: error.message };
    }
    if (error instanceof ForbiddenError) {
      return { success: false, error: error.message };
    }
    console.error("[removeUserFromSociety]", error);
    return { success: false, error: "Erreur lors du retrait" };
  }
}

export async function deleteUser(userId: string): Promise<ActionResult> {
  try {
    const context = await requireAuthenticatedActionContext();

    await requireSuperAdmin(context.userId);

    // Empêcher de se supprimer soi-même
    if (userId === context.userId) {
      return { success: false, error: "Vous ne pouvez pas supprimer votre propre compte" };
    }

    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) return { success: false, error: "Utilisateur introuvable" };

    // Supprimer les relations puis l'utilisateur en transaction
    await prisma.$transaction([
      prisma.userSociety.deleteMany({ where: { userId } }),
      prisma.account.deleteMany({ where: { userId } }),
      prisma.session.deleteMany({ where: { userId } }),
      prisma.auditLog.updateMany({ where: { userId }, data: { userId: null } }),
      prisma.user.delete({ where: { id: userId } }),
    ]);

    await createAuditLog({
      societyId: "system",
      userId: context.userId,
      action: "DELETE",
      entity: "User",
      entityId: userId,
      details: { deletedEmail: user.email },
    });

    revalidatePath("/administration/utilisateurs");
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) {
      return { success: false, error: error.message };
    }
    if (error instanceof ForbiddenError) {
      return { success: false, error: error.message };
    }
    console.error("[deleteUser]", error);
    return { success: false, error: "Erreur lors de la suppression" };
  }
}

export async function changePassword(
  input: {
    currentPassword: string;
    newPassword: string;
    confirmPassword: string;
  }
): Promise<ActionResult> {
  try {
    const context = await requireAuthenticatedActionContext();

    const parsed = changePasswordSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }

    const user = await prisma.user.findUnique({
      where: { id: context.userId },
    });
    if (!user) {
      return { success: false, error: "Utilisateur introuvable" };
    }

    const isValid = await compare(parsed.data.currentPassword, user.passwordHash);
    if (!isValid) {
      return { success: false, error: "Mot de passe actuel incorrect" };
    }

    const newHash = await hash(parsed.data.newPassword, 12);
    await prisma.user.update({
      where: { id: context.userId },
      data: { passwordHash: newHash },
    });

    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) {
      return { success: false, error: error.message };
    }
    console.error("[changePassword]", error);
    return { success: false, error: "Erreur lors du changement de mot de passe" };
  }
}

export async function getUsersNotInSociety(societyId: string) {
  const context = await getOptionalSocietyActionContext(societyId, "ADMIN_SOCIETE");
  if (!context) return [];
  const visibles = await utilisateursVisiblesPourAdmin(context.userId);

  // Récupérer tous les userId déjà dans la société
  const existing = await prisma.userSociety.findMany({
    where: { societyId },
    select: { userId: true },
  });
  const existingIds = existing.map((e) => e.userId);

  return prisma.user.findMany({
    where: {
      isActive: true,
      id: visibles === "tous" ? { notIn: existingIds } : { notIn: existingIds, in: [...visibles] },
    },
    select: {
      id: true,
      email: true,
      name: true,
      firstName: true,
    },
    orderBy: { name: "asc" },
  });
}

export async function getUsers(societyId?: string) {
  const context = await getOptionalAuthenticatedActionContext();
  if (!context) return [];

  if (societyId) {
    if (!(await getOptionalSocietyActionContext(societyId, "ADMIN_SOCIETE"))) return [];

    const memberships = await prisma.userSociety.findMany({
      where: { societyId },
      include: {
        user: {
          select: {
            id: true,
            email: true,
            name: true,
            firstName: true,
            isActive: true,
            lastLoginAt: true,
            createdAt: true,
            emailCopyEnabled: true,
          },
        },
      },
      orderBy: { user: { name: "asc" } },
    });

    return memberships.map((m) => ({
      ...m.user,
      role: m.role,
    }));
  }

  // SUPER_ADMIN : tous les utilisateurs
  await requireSuperAdmin(context.userId);

  return prisma.user.findMany({
    select: {
      id: true,
      email: true,
      name: true,
      firstName: true,
      isActive: true,
      lastLoginAt: true,
      createdAt: true,
      userSocieties: {
        include: { society: { select: { id: true, name: true } } },
      },
    },
    orderBy: { name: "asc" },
  });
}

// ─── RBAC v2 : Module permissions ─────────────────────────────────────────────

/**
 * Retrieves the module permissions for a user in a society.
 * Returns the role and effective permissions (custom or defaults).
 */
export async function getModulePermissions(
  userId: string,
  societyId: string
): Promise<ActionResult<{ role: string; modulePermissions: ModulePermissions; isCustom: boolean }>> {
  try {
    await requireSocietyActionContext(societyId, "ADMIN_SOCIETE");

    const membership = await prisma.userSociety.findUnique({
      where: { userId_societyId: { userId, societyId } },
    });

    if (!membership) {
      return { success: false, error: "Utilisateur non membre de cette société" };
    }

    const { getDefaultPermissions } = await import("@/lib/permissions");
    const raw = membership.modulePermissions;
    const isCustom = raw != null;
    const modulePermissions: ModulePermissions = isCustom
      ? (raw as ModulePermissions)
      : getDefaultPermissions(membership.role);

    return {
      success: true,
      data: { role: membership.role, modulePermissions, isCustom },
    };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) {
      return { success: false, error: error.message };
    }
    if (error instanceof ForbiddenError) {
      return { success: false, error: error.message };
    }
    console.error("[getModulePermissions]", error);
    return { success: false, error: "Erreur lors de la récupération des permissions" };
  }
}

/**
 * Updates the per-module permissions for a user in a society.
 * Only ADMIN_SOCIETE+ can update permissions.
 * Setting permissions to null resets to role defaults.
 */
export async function updateModulePermissions(
  input: UpdateModulePermissionsInput
): Promise<ActionResult> {
  try {
    const parsed = updateModulePermissionsSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }

    const { userId, societyId, modulePermissions } = parsed.data;

    // Only ADMIN_SOCIETE+ can change permissions
    const context = await requireSocietyActionContext(societyId, "ADMIN_SOCIETE");

    // Verify target user is a member
    const membership = await prisma.userSociety.findUnique({
      where: { userId_societyId: { userId, societyId } },
    });
    if (!membership) {
      return { success: false, error: "Utilisateur non membre de cette société" };
    }

    // Cannot modify SUPER_ADMIN permissions unless you are one
    if (membership.role === "SUPER_ADMIN") {
      await requireSuperAdmin(context.userId);
    }

    // Cannot modify your own permissions
    if (userId === context.userId) {
      return { success: false, error: "Vous ne pouvez pas modifier vos propres permissions" };
    }

    await prisma.userSociety.update({
      where: { userId_societyId: { userId, societyId } },
      data: { modulePermissions: modulePermissions as Record<string, string[]> },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "UserSociety",
      entityId: `${userId}-${societyId}`,
      details: {
        targetUserId: userId,
        action: "UPDATE_MODULE_PERMISSIONS",
        modulePermissions,
      },
    });

    revalidatePath(`/administration/utilisateurs/${userId}/permissions`);
    revalidatePath("/administration/utilisateurs");

    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) {
      return { success: false, error: error.message };
    }
    if (error instanceof ForbiddenError) {
      return { success: false, error: error.message };
    }
    console.error("[updateModulePermissions]", error);
    return { success: false, error: "Erreur lors de la mise à jour des permissions" };
  }
}

/**
 * Resets module permissions for a user back to role defaults (sets to null).
 */
export async function resetModulePermissions(
  userId: string,
  societyId: string
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, "ADMIN_SOCIETE");

    const membership = await prisma.userSociety.findUnique({
      where: { userId_societyId: { userId, societyId } },
    });
    if (!membership) {
      return { success: false, error: "Utilisateur non membre de cette société" };
    }

    // Mêmes garde-fous que updateModulePermissions : pas sur soi-même, et les
    // permissions d'un SUPER_ADMIN ne sont touchées que par un SUPER_ADMIN.
    if (userId === context.userId) {
      return { success: false, error: "Vous ne pouvez pas réinitialiser vos propres permissions" };
    }
    if (membership.role === "SUPER_ADMIN") {
      await requireSuperAdmin(context.userId);
    }

    await prisma.userSociety.update({
      where: { userId_societyId: { userId, societyId } },
      data: { modulePermissions: Prisma.DbNull },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "UserSociety",
      entityId: `${userId}-${societyId}`,
      details: {
        targetUserId: userId,
        action: "RESET_MODULE_PERMISSIONS",
      },
    });

    revalidatePath(`/administration/utilisateurs/${userId}/permissions`);
    revalidatePath("/administration/utilisateurs");

    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) {
      return { success: false, error: error.message };
    }
    if (error instanceof ForbiddenError) {
      return { success: false, error: error.message };
    }
    console.error("[resetModulePermissions]", error);
    return { success: false, error: "Erreur lors de la réinitialisation des permissions" };
  }
}

// ─── Gestion globale des utilisateurs (multi-propriétaire / multi-société) ──

export type UserAccess = {
  proprietaireId: string;
  proprietaireLabel: string;
  societyId: string;
  societyName: string;
  role: string;
};

export type ManagedUser = {
  id: string;
  email: string;
  name: string | null;
  firstName: string | null;
  isActive: boolean;
  lastLoginAt: string | null;
  emailCopyEnabled: boolean;
  accesses: UserAccess[];
};

export type AvailableSociety = {
  id: string;
  name: string;
  proprietaireId: string;
  proprietaireLabel: string;
};

/**
 * Récupère tous les utilisateurs gérés par l'administrateur courant,
 * regroupés avec leurs accès propriétaire → société → rôle.
 */
export async function getAllManagedUsers(): Promise<
  ActionResult<{ users: ManagedUser[]; societies: AvailableSociety[] }>
> {
  try {
    const context = await requireAuthenticatedActionContext();

    const proprietaires = await prisma.proprietaire.findMany({
      where: { userId: context.userId },
      select: {
        id: true,
        label: true,
        societies: {
          select: {
            id: true,
            name: true,
            userSocieties: {
              include: {
                user: {
                  select: {
                    id: true,
                    email: true,
                    name: true,
                    firstName: true,
                    isActive: true,
                    lastLoginAt: true,
                    emailCopyEnabled: true,
                  },
                },
              },
            },
          },
        },
      },
    });

    const userMap = new Map<string, ManagedUser>();
    const societies: AvailableSociety[] = [];

    for (const prop of proprietaires) {
      for (const society of prop.societies) {
        societies.push({
          id: society.id,
          name: society.name,
          proprietaireId: prop.id,
          proprietaireLabel: prop.label,
        });

        for (const ms of society.userSocieties) {
          const u = ms.user;
          if (!userMap.has(u.id)) {
            userMap.set(u.id, {
              id: u.id,
              email: u.email,
              name: u.name,
              firstName: u.firstName,
              isActive: u.isActive,
              lastLoginAt: u.lastLoginAt?.toISOString() ?? null,
              emailCopyEnabled: u.emailCopyEnabled,
              accesses: [],
            });
          }
          userMap.get(u.id)!.accesses.push({
            proprietaireId: prop.id,
            proprietaireLabel: prop.label,
            societyId: society.id,
            societyName: society.name,
            role: ms.role,
          });
        }
      }
    }

    return {
      success: true,
      data: {
        users: Array.from(userMap.values()).sort((a, b) =>
          (a.name ?? "").localeCompare(b.name ?? "")
        ),
        societies,
      },
    };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) {
      return { success: false, error: error.message };
    }
    console.error("[getAllManagedUsers]", error);
    return { success: false, error: "Erreur lors de la récupération" };
  }
}

// ─── Toggle BCC email copy ───────────────────────────────────────────────────

/**
 * Active/désactive la copie cachée des emails pour un utilisateur.
 * - ADMIN_SOCIETE peut le faire pour n'importe quel membre de la société.
 * - Les autres rôles ne peuvent le faire que pour eux-mêmes.
 */
export async function toggleEmailCopy(
  targetUserId: string,
  societyId: string,
  enabled: boolean
): Promise<ActionResult> {
  try {
    const context = await requireAuthenticatedActionContext();

    // Vérifier l'accès à la société
    const membership = await prisma.userSociety.findUnique({
      where: { userId_societyId: { userId: context.userId, societyId } },
    });
    if (!membership) {
      return { success: false, error: "Accès refusé" };
    }

    const isAdmin = ["SUPER_ADMIN", "ADMIN_SOCIETE"].includes(membership.role);
    const isSelf = targetUserId === context.userId;

    // Un non-admin ne peut modifier que sa propre copie cachée
    if (!isAdmin && !isSelf) {
      return { success: false, error: "Vous ne pouvez modifier cette option que pour votre propre compte" };
    }

    if (!isSelf) {
      // Anti-IDOR : la cible doit être membre de cette société.
      const targetMembership = await prisma.userSociety.findUnique({
        where: { userId_societyId: { userId: targetUserId, societyId } },
        select: { role: true },
      });
      if (!targetMembership) {
        return { success: false, error: "Utilisateur non membre de cette société" };
      }
      // Un ADMIN_SOCIETE ne modifie pas le compte d'un SUPER_ADMIN.
      if (targetMembership.role === "SUPER_ADMIN" && membership.role !== "SUPER_ADMIN") {
        return { success: false, error: "Accès refusé" };
      }
    }

    await prisma.user.update({
      where: { id: targetUserId },
      data: { emailCopyEnabled: enabled },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "User",
      entityId: targetUserId,
      details: { action: "TOGGLE_EMAIL_COPY", enabled, targetUserId },
    });

    revalidatePath("/compte/utilisateurs");
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) {
      return { success: false, error: error.message };
    }
    console.error("[toggleEmailCopy]", error);
    return { success: false, error: "Erreur lors de la modification" };
  }
}
