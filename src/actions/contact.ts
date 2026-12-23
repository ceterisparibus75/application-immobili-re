"use server";
import { utilisateursVisiblesPourAdmin } from "@/lib/admin-user-visibility";
import { adminGrantError } from "@/lib/admin-grant";

import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/permissions";
import { createAuditLog } from "@/lib/audit";
import { alertAdminGranted } from "@/lib/security-alerts";
import {
  createContactSchema,
  updateContactSchema,
  type CreateContactInput,
  type UpdateContactInput,
} from "@/validations/contact";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/actions/society";
import { hash } from "bcryptjs";
import { randomBytes } from "crypto";
import { sendNewUserEmail } from "@/lib/email";
import { deliverEmail } from "@/lib/email-delivery";
import { newMemberRefusal, reserveSeatUnderLock, SeatLimitError } from "@/lib/society-seat";
import { getUserSeatLimit, userEndOfPeriodWarning, type UserSeatLimit } from "@/lib/plan-limits";
import { env } from "@/lib/env";
import { Prisma } from "@/generated/prisma/client";
import {
  contactInvitationStatus,
  invitationDeliveryData,
  invitationNeedsEmail,
  invitationNotSentMessage,
  type ContactInvitationStatus,
} from "@/lib/contact-invitation";
import { joinFieldLabels, tenantSyncedFieldChanges } from "@/lib/tenant-contact-sync";
import {
  getOptionalSocietyActionContext,
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";

export async function createContact(
  societyId: string,
  input: CreateContactInput
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "contacts", permission: "write" });

    const parsed = createContactSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }

    const contact = await prisma.contact.create({
      data: {
        societyId,
        contactType: parsed.data.contactType,
        name: parsed.data.name,
        company: parsed.data.company ?? null,
        specialty: parsed.data.specialty ?? null,
        email: parsed.data.email || null,
        phone: parsed.data.phone ?? null,
        mobile: parsed.data.mobile ?? null,
        addressLine1: parsed.data.addressLine1 ?? null,
        city: parsed.data.city ?? null,
        postalCode: parsed.data.postalCode ?? null,
        notes: parsed.data.notes ?? null,
      },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "Contact",
      entityId: contact.id,
      details: { name: parsed.data.name, contactType: parsed.data.contactType },
    });

    revalidatePath("/contacts");
    return { success: true, data: { id: contact.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[createContact]", error);
    return { success: false, error: "Erreur lors de la création" };
  }
}

export async function updateContact(
  societyId: string,
  input: UpdateContactInput
): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "GESTIONNAIRE", module: "contacts", permission: "write" });

    const parsed = updateContactSchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }

    const { id, email, ...rest } = parsed.data;

    const existing = await prisma.contact.findFirst({
      where: { id, societyId },
    });
    if (!existing) return { success: false, error: "Contact introuvable" };

    const emailUpdate = email !== undefined ? { email: email || null } : {};

    // Fiche liée à un locataire (A590) : nom, société, courriel et téléphones
    // viennent du locataire et y seraient rétablis par la synchronisation.
    // Ils se modifient sur la fiche du locataire ; les renvoyer inchangés est
    // admis (formulaire complet), les changer ici est refusé sans rien écrire.
    if (existing.tenantId) {
      const changes = tenantSyncedFieldChanges(existing, { ...rest, ...emailUpdate });
      if (changes.length > 0) {
        const fields = joinFieldLabels(changes.map((c) => c.field));
        return {
          success: false,
          error: `Ce contact est la fiche d'annuaire d'un locataire : ${fields} ${changes.length > 1 ? "se modifient" : "se modifie"} sur la fiche du locataire (Locataires), qui met l'annuaire à jour. Rien n'a été enregistré.`,
        };
      }
    }

    await prisma.contact.update({
      where: { id },
      // Absent = inchangé ; null ou vide = courriel retiré.
      data: { ...rest, ...emailUpdate },
    });

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "UPDATE",
      entity: "Contact",
      entityId: id,
      details: { updatedFields: Object.keys(parsed.data) },
    });

    revalidatePath("/contacts");
    revalidatePath(`/contacts/${id}`);
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[updateContact]", error);
    return { success: false, error: "Erreur lors de la mise à jour" };
  }
}

export async function getContacts(societyId: string) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "contacts", permission: "read" });
  if (!context) return [];

  return prisma.contact.findMany({
    where: { societyId, isActive: true },
    orderBy: [{ contactType: "asc" }, { name: "asc" }],
  });
}

export async function getContactById(societyId: string, contactId: string) {
  const context = await getOptionalSocietyActionContext(societyId, { module: "contacts", permission: "read" });
  if (!context) return null;

  return prisma.contact.findFirst({
    where: { id: contactId, societyId },
    include: { contactNotes: { orderBy: { createdAt: "desc" } } },
  });
}


const ROLES_INVITATION_CONTACT = ["ADMIN_SOCIETE", "GESTIONNAIRE", "COMPTABLE", "LECTURE"] as const;
type RoleInvitationContact = (typeof ROLES_INVITATION_CONTACT)[number];

export async function inviteContactAsUser(
  societyId: string,
  contactId: string,
  role: string = "LECTURE",
  options?: { acceptEndOfPeriodWarning?: boolean; currentPassword?: string }
): Promise<ActionResult<{ userId: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, { minRole: "ADMIN_SOCIETE", module: "utilisateurs", permission: "write" });

    // Rôle contrôlé côté serveur (14/12/2026) : l'action est appelable directement, un rôle
    // hors liste (SUPER_ADMIN notamment) donnait l'accès super-administrateur à la plateforme.
    if (!ROLES_INVITATION_CONTACT.includes(role as RoleInvitationContact)) {
      return { success: false, error: "Rôle non autorisé pour une invitation" };
    }
    const roleInvite = role as RoleInvitationContact;
    const refusal = await adminGrantError(context.userId, societyId, role, options?.currentPassword);
    if (refusal) return { success: false, error: refusal };

    // Récupérer le contact
    const contact = await prisma.contact.findFirst({
      where: { id: contactId, societyId },
    });
    if (!contact) return { success: false, error: "Contact introuvable" };
    if (!contact.email) return { success: false, error: "Le contact n'a pas d'adresse email" };

    const email = contact.email.toLowerCase();

    const existing = await prisma.user.findUnique({
      where: { email },
      select: { id: true, lastLoginAt: true },
    });

    if (existing) {
      const visibles = await utilisateursVisiblesPourAdmin(context.userId);
      if (visibles !== "tous" && !visibles.has(existing.id)) {
        return { success: false, error: "Utilisateur introuvable" };
      }
    }

    // Compte déjà actif (déjà connecté) : simple rattachement, sans identifiants à envoyer.
    if (existing && !invitationNeedsEmail(existing)) {
      const membership = await prisma.userSociety.findUnique({
        where: { userId_societyId: { userId: existing.id, societyId } },
        select: { id: true },
      });
      if (membership) {
        return { success: false, error: "Cet utilisateur est déjà membre de cette société" };
      }
      // Nouvelle place dans la société : abonnement et limite d'utilisateurs de l'offre,
      // même contrôle et même message que `assignUserToSociety`.
      const refusal = await newMemberRefusal(societyId);
      if (refusal) return { success: false, error: refusal };
      // Au-delà de la formule de l'état final (« Additionner, prévenir ») : accord requis.
      const endWarning = options?.acceptEndOfPeriodWarning ? null : await userEndOfPeriodWarning(societyId);
      if (endWarning) return { success: false, error: endWarning, confirmationRequired: endWarning };
      const activeSeatLimit = await getUserSeatLimit(societyId);
      // Ajout sous le verrou `user-limit:<société>` avec plafond recompté (18/12/2026).
      try {
        const reservation = await prisma.$transaction(async (tx) => {
          const seat = await reserveSeatUnderLock(tx, { societyId, userId: existing.id, seatLimit: activeSeatLimit });
          if (seat.alreadyMember) return seat;
          await tx.userSociety.createMany({
            data: [{ userId: existing.id, societyId, role: roleInvite }],
            skipDuplicates: true,
          });
          return seat;
        });
        if (reservation.alreadyMember) {
          return { success: false, error: "Cet utilisateur est déjà membre de cette société" };
        }
      } catch (error) {
        if (error instanceof SeatLimitError) return { success: false, error: error.message };
        throw error;
      }
      await createAuditLog({
        societyId,
        userId: context.userId,
        action: "CREATE",
        entity: "UserSociety",
        entityId: existing.id,
        details: { email, role, source: "contact_invite" },
      });
      // Alerte de sécurité aux administrateurs (revue du 20/12/2026).
      await alertAdminGranted({ societyId, targetUserId: existing.id, role: roleInvite, actorUserId: context.userId });
      revalidatePath("/contacts");
      revalidatePath(`/contacts/${contactId}`);
      revalidatePath("/administration/utilisateurs");
      return { success: true, data: { userId: existing.id } };
    }

    // Compte nouveau ou jamais connecté : (re)création des identifiants, rattachement et envoi.
    // Le renvoi à un membre déjà rattaché n'occupe pas de place supplémentaire : seule une
    // nouvelle place est soumise à l'abonnement et à la limite d'utilisateurs de l'offre.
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

    // Création du compte et rattachement dans une même transaction (A166) : plus de compte sans
    // société. Rattachement idempotent (upsert) : une reprise après panne retrouve le même état.
    // Aléa cryptographique (Math.random est prévisible).
    const tempPassword = randomBytes(12).toString("base64url") + "A1!";
    const passwordHash = await hash(tempPassword, 12);

    let userId: string;
    try {
      userId = await prisma.$transaction(async (tx) => {
        // Nouvelle place recomptée sous le verrou `user-limit:<société>` (18/12/2026).
        await reserveSeatUnderLock(tx, { societyId, userId: existing?.id ?? null, seatLimit });
        const user = existing
          ? await tx.user.update({
              where: { id: existing.id, email, lastLoginAt: null },
              data: { passwordHash },
              select: { id: true },
            })
          : await tx.user.create({ data: { email, name: contact.name, passwordHash }, select: { id: true } });
        await tx.userSociety.upsert({
          where: { userId_societyId: { userId: user.id, societyId } },
          update: {},
          create: { userId: user.id, societyId, role: roleInvite },
        });
        return user.id;
      });
    } catch (error) {
      if (error instanceof SeatLimitError) return { success: false, error: error.message };
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
        return { success: false, error: "Le compte a changé. Actualisez la fiche avant de réessayer." };
      }
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        return {
          success: false,
          error: "Une invitation est déjà en cours pour cette adresse : réessayez dans un instant.",
        };
      }
      throw error;
    }

    // Envoi contrôlé (A165) : seul un courriel accepté par la messagerie compte comme envoyé.
    const delivery = await deliverEmail(
      "inviteContactAsUser",
      () => sendNewUserEmail({
        to: email,
        name: contact.name,
        email,
        password: tempPassword,
        appUrl: env.AUTH_URL,
      }),
      { societyId, userId, contactId },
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
        source: "contact_invite",
        contactId,
        event: delivery.ok ? (existing ? "INVITATION_RESENT" : "INVITATION_SENT") : "INVITATION_NOT_SENT",
      },
    });
    if (!alreadyMember) {
      await alertAdminGranted({ societyId, targetUserId: userId, role: roleInvite, actorUserId: context.userId });
    }

    revalidatePath("/contacts");
    revalidatePath(`/contacts/${contactId}`);
    revalidatePath("/administration/utilisateurs");

    if (!delivery.ok) {
      return { success: false, error: invitationNotSentMessage(contact.name, delivery.error) };
    }
    return { success: true, data: { userId } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[inviteContactAsUser]", error);
    return { success: false, error: "Erreur lors de l'invitation" };
  }
}

/** État de l'invitation du contact dans la société (fiche contact). */
export async function getContactInvitationStatus(
  societyId: string,
  contactId: string,
): Promise<ContactInvitationStatus | null> {
  const context = await getOptionalSocietyActionContext(societyId, { module: "contacts", permission: "read" });
  if (!context) return null;

  const contact = await prisma.contact.findFirst({
    where: { id: contactId, societyId },
    select: { email: true },
  });
  if (!contact?.email) return null;

  const user = await prisma.user.findUnique({
    where: { email: contact.email.toLowerCase() },
    select: { id: true, lastLoginAt: true },
  });
  const membership = user
    ? await prisma.userSociety.findUnique({
        where: { userId_societyId: { userId: user.id, societyId } },
        select: { invitationSentAt: true, invitationError: true },
      })
    : null;
  return contactInvitationStatus(user, membership);
}
