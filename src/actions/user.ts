"use server";
import { adminGrantError } from "@/lib/admin-grant";

import { hashResetToken, RESET_LINK_SCOPE } from "@/lib/reset-token";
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
import { checkSubscriptionActive, getUserSeatLimit, userEndOfPeriodWarning, type UserSeatLimit } from "@/lib/plan-limits";
import { createAuditLog } from "@/lib/audit";
import { alertAdminGranted } from "@/lib/security-alerts";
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
import { deliverEmail } from "@/lib/email-delivery";
import { newMemberRefusal, reserveSeatUnderLock, SeatLimitError } from "@/lib/society-seat";
import { invitationDeliveryData, invitationNotSentMessage } from "@/lib/contact-invitation";
import { env } from "@/lib/env";
import { getReauthAttemptRatelimit } from "@/lib/rate-limit";
import type { ActionResult } from "./society";

/** Où trouver « Renvoyer l'invitation » (administration et Compte › Utilisateurs). */
const INVITATION_RETRY_PLACE = "dans la liste des utilisateurs";
/** Durée de validité du lien d'activation envoyé dans l'invitation. */
const INVITATION_TOKEN_TTL_MS = 72 * 60 * 60 * 1000;

function displayName(name: string | null | undefined, firstName: string | null | undefined, email: string): string {
  return `${name ?? ""}${firstName ? " " + firstName : ""}`.trim() || email;
}

/** Envoi du lien d'activation par la brique commune : seul un courriel accepté compte comme envoyé. */
async function deliverInvitation(
  scope: string,
  user: { id: string; email: string; label: string },
  resetToken: string,
  context: Record<string, unknown>,
  societyName?: string,
) {
  const baseUrl = env.AUTH_URL ?? "http://localhost:3000";
  return deliverEmail(
    scope,
    () => sendNewUserInviteEmail({
      to: user.email,
      name: user.label,
      email: user.email,
      resetUrl: `${baseUrl}/reset-password?token=${resetToken}`,
      appUrl: baseUrl,
      ...(societyName ? { societyName } : {}),
    }),
    { userId: user.id, ...context },
  );
}

/**
 * Crée un utilisateur ET le rattache à la société, en une seule opération (audit Codex du
 * 16/12/2026, A232-A233 ; aligné sur `inviteContactAsUser`).
 *
 * - L'appelant doit administrer `societyId` (ADMIN_SOCIETE ou SUPER_ADMIN de CETTE société) ;
 *   seul un super-administrateur crée un super-administrateur.
 * - Compte déjà actif (déjà connecté) : `alreadyActive`, sans courriel ; l'appelant le rattache
 *   par `assignUserToSociety` (cloisonnement entre clients, plafond pour un nouveau membre).
 * - Compte nouveau ou jamais connecté : abonnement et limite d'utilisateurs contrôlés pour une
 *   nouvelle place (`newMemberRefusal`, règle commune), puis compte (créé, ou lien d'activation
 *   renouvelé) et rattachement écrits dans une même transaction, sous verrou consultatif du
 *   plafond (`lockSocietySeats`, plafond recompté) : plus de compte sans société, plus de
 *   dépassement par deux créations simultanées. Rattachement idempotent (upsert, rôle existant
 *   conservé) : un nouvel essai après une panne retrouve le même état et renvoie l'invitation.
 * - L'invitation ne part qu'après le rattachement ; son résultat est contrôlé (`deliverEmail`)
 *   et suivi sur `UserSociety.invitationSentAt` / `invitationError`. Un refus de la messagerie
 *   renvoie `success: false` avec son motif (et `data.id` : le compte existe et est rattaché) ;
 *   l'invitation reste « à renvoyer ».
 */
export async function createUser(
  input: CreateUserInput,
  options?: { acceptEndOfPeriodWarning?: boolean; currentPassword?: string }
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

    const refusal = await adminGrantError(context.userId, societyId, role, options?.currentPassword);
    if (refusal) return { success: false, error: refusal };
    const email = data.email.toLowerCase();
    const label = displayName(data.name, data.firstName, email);
    const existing = await prisma.user.findUnique({
      where: { email },
      select: { id: true, lastLoginAt: true, resetToken: true },
    });
    if (existing) {
      const visibles = await utilisateursVisiblesPourAdmin(context.userId);
      if (visibles !== "tous" && !visibles.has(existing.id)) {
        return { success: false, error: "Utilisateur introuvable" };
      }
    }
    if (existing?.lastLoginAt) {
      // Compte déjà actif : l'appelant l'assigne à la société (cloisonnement de assignUserToSociety)
      return { success: true, data: { id: existing.id, alreadyActive: true } };
    }

    // Nouvelle place dans la société : abonnement et limite d'utilisateurs de l'offre.
    const alreadyMember = existing
      ? await prisma.userSociety.findUnique({
          where: { userId_societyId: { userId: existing.id, societyId } },
          select: { id: true },
        })
      : null;
    let seatLimit: UserSeatLimit = { limited: false };
    if (!alreadyMember) {
      const refusal = await newMemberRefusal(societyId);
      if (refusal) return { success: false, error: refusal };
      // Au-delà de la formule de l'état final (« Additionner, prévenir ») : accord requis.
      const endWarning = options?.acceptEndOfPeriodWarning ? null : await userEndOfPeriodWarning(societyId);
      if (endWarning) return { success: false, error: endWarning, confirmationRequired: endWarning };
      seatLimit = await getUserSeatLimit(societyId);
    }

    // Lien de création du mot de passe (valide 72 h)
    const resetToken = randomBytes(32).toString("hex");
    const resetTokenExpiresAt = new Date(Date.now() + INVITATION_TOKEN_TTL_MS);

    let userId: string;
    try {
      const passwordHash = existing ? null : await hash(randomBytes(16).toString("base64url"), 12);
      userId = await prisma.$transaction(async (tx) => {
        // Sérialise les ajouts de membres de la société (plafond du plan recompté sous verrou).
        await reserveSeatUnderLock(tx, { societyId, userId: existing?.id ?? null, seatLimit });

        const user = existing
          ? await tx.user.update({
              where: { id: existing.id, email, lastLoginAt: null, AND: { resetToken: existing.resetToken } },
              data: { resetToken: hashResetToken(resetToken, RESET_LINK_SCOPE), resetTokenExpiresAt },
              select: { id: true },
            })
          : await tx.user.create({
              data: {
                email,
                name: data.name,
                firstName: data.firstName || null,
                passwordHash: passwordHash!,
                resetToken: hashResetToken(resetToken, RESET_LINK_SCOPE),
                resetTokenExpiresAt,
              },
              select: { id: true },
            });
        // Rattachement idempotent : un rôle existant est conservé.
        await tx.userSociety.upsert({
          where: { userId_societyId: { userId: user.id, societyId } },
          update: {},
          create: { userId: user.id, societyId, role },
        });
        return user.id;
      });
    } catch (error) {
      if (error instanceof SeatLimitError) return { success: false, error: error.message };
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        return {
          success: false,
          error: "Une invitation est déjà en cours pour cette adresse : réessayez dans un instant.",
        };
      }
      throw error;
    }

    const society = await prisma.society.findUnique({ where: { id: societyId }, select: { name: true } });
    const delivery = await deliverInvitation(
      "createUser",
      { id: userId, email, label },
      resetToken,
      { societyId },
      society?.name ?? undefined,
    );
    await prisma.userSociety.updateMany({
      where: { userId, societyId },
      data: invitationDeliveryData(delivery),
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: existing ? "UPDATE" : "CREATE",
      entity: "User",
      entityId: userId,
      details: {
        email,
        role,
        source: "admin_create",
        accountCreated: !existing,
        event: delivery.ok ? (existing ? "INVITATION_RESENT" : "INVITATION_SENT") : "INVITATION_NOT_SENT",
      },
    });
    // Alerte de sécurité aux administrateurs (revue du 20/12/2026).
    if (!alreadyMember) {
      await alertAdminGranted({ societyId, targetUserId: userId, role, actorUserId: context.userId });
    }

    revalidatePath("/administration/utilisateurs");
    revalidatePath("/compte/utilisateurs");

    if (!delivery.ok) {
      // `data.id` : le compte existe et est rattaché (l'écran ferme le formulaire).
      return {
        success: false,
        error: invitationNotSentMessage(label, delivery.error, INVITATION_RETRY_PLACE),
        data: { id: userId },
      };
    }
    return { success: true, data: { id: userId } };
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
 * d'une société que l'appelant administre (anti-IDOR) ; résultat de la messagerie contrôlé
 * (`deliverEmail`) et suivi sur les rattachements que l'appelant administre (tous les
 * rattachements du compte pour un super-administrateur) : `invitationSentAt` / `invitationError`.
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
      data: { resetToken: hashResetToken(resetToken, RESET_LINK_SCOPE), resetTokenExpiresAt: new Date(Date.now() + INVITATION_TOKEN_TTL_MS) },
    });

    const delivery = await deliverInvitation(
      "resendInvitation",
      { id: user.id, email: user.email, label: displayName(user.name, user.firstName, user.email) },
      resetToken,
      { requestedBy: context.userId },
    );
    // Trace sur les seuls rattachements visibles de l'appelant (jamais ceux d'un autre client).
    await prisma.userSociety.updateMany({
      where: visibles === "tous"
        ? { userId }
        : { userId, societyId: { in: adminships.map((m) => m.societyId) } },
      data: invitationDeliveryData(delivery),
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
  input: AssignUserToSocietyInput,
  options?: { acceptEndOfPeriodWarning?: boolean; currentPassword?: string }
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

    const refusal = await adminGrantError(context.userId, societyId, role, options?.currentPassword);
    if (refusal) return { success: false, error: refusal };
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
    // Règle commune `newMemberRefusal` (abonnement puis limite), comme createUser et inviteContactAsUser.
    let seatLimit: UserSeatLimit = { limited: false };
    if (!existingMembership) {
      const refusal = await newMemberRefusal(societyId);
      if (refusal) return { success: false, error: refusal };
      // Au-delà de la formule de l'état final (« Additionner, prévenir ») : accord requis.
      const endWarning = options?.acceptEndOfPeriodWarning ? null : await userEndOfPeriodWarning(societyId);
      if (endWarning) return { success: false, error: endWarning, confirmationRequired: endWarning };
      seatLimit = await getUserSeatLimit(societyId);
    }

    // Ajout sous le verrou `user-limit:<société>` (18/12/2026) : rattachement relu et plafond
    // recompté sous verrou — deux ajouts simultanés ne dépassent plus le plafond. Un membre
    // devenu rattaché entre-temps n'est pas compté (simple changement de rôle).
    try {
      await prisma.$transaction(async (tx) => {
        await reserveSeatUnderLock(tx, { societyId, userId, seatLimit });
        await tx.userSociety.upsert({
          where: {
            userId_societyId: { userId, societyId },
          },
          create: { userId, societyId, role },
          update: { role },
        });
      });
    } catch (error) {
      if (error instanceof SeatLimitError) return { success: false, error: error.message };
      throw error;
    }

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
    // Alerte de sécurité aux administrateurs : nouvel administrateur ou promotion.
    if (existingMembership?.role !== "ADMIN_SOCIETE" && existingMembership?.role !== "SUPER_ADMIN") {
      await alertAdminGranted({ societyId, targetUserId: userId, role, actorUserId: context.userId });
    }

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

    // Même compteur d'essais que la confirmation d'un changement d'IBAN (relecture du
    // 20/12/2026) : sinon cette action servait à deviner le mot de passe sans limite.
    const { success: underLimit } = await getReauthAttemptRatelimit().limit(`user:${context.userId}`);
    if (!underLimit) {
      return { success: false, error: "Trop d'essais de mot de passe. Réessayez dans 15 minutes." };
    }
    const isValid = await compare(parsed.data.currentPassword, user.passwordHash);
    if (!isValid) {
      return { success: false, error: "Mot de passe actuel incorrect" };
    }

    const newHash = await hash(parsed.data.newPassword, 12);
    await prisma.user.update({
      where: { id: context.userId, passwordHash: user.passwordHash },
      data: { passwordHash: newHash, sessionVersion: { increment: 1 }, resetToken: null, resetTokenExpiresAt: null },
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
      invitationSentAt: m.invitationSentAt,
      invitationError: m.invitationError,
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
  /** Dernier envoi d'invitation accepté par la messagerie (tous rattachements), ISO */
  invitationSentAt: string | null;
  /** Motif du dernier échec d'envoi de l'invitation */
  invitationError: string | null;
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
              invitationSentAt: null,
              invitationError: null,
              accesses: [],
            });
          }
          const managed = userMap.get(u.id)!;
          // Invitation : l'envoi accepté le plus récent fait foi ; à défaut, le motif d'échec.
          const sentAt = ms.invitationSentAt?.toISOString() ?? null;
          if (sentAt && (!managed.invitationSentAt || sentAt > managed.invitationSentAt)) {
            managed.invitationSentAt = sentAt;
          }
          managed.invitationError = managed.invitationSentAt ? null : managed.invitationError ?? ms.invitationError ?? null;
          managed.accesses.push({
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
