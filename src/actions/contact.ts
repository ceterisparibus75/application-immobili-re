"use server";

import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/permissions";
import { createAuditLog } from "@/lib/audit";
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
import { env } from "@/lib/env";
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
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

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
    const context = await requireSocietyActionContext(societyId, "GESTIONNAIRE");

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

    await prisma.contact.update({
      where: { id },
      // Absent = inchangé ; null ou vide = courriel retiré.
      data: { ...rest, ...(email !== undefined ? { email: email || null } : {}) },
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
  const context = await getOptionalSocietyActionContext(societyId);
  if (!context) return [];

  return prisma.contact.findMany({
    where: { societyId, isActive: true },
    orderBy: [{ contactType: "asc" }, { name: "asc" }],
  });
}

export async function getContactById(societyId: string, contactId: string) {
  const context = await getOptionalSocietyActionContext(societyId);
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
  role: string = "LECTURE"
): Promise<ActionResult<{ userId: string }>> {
  try {
    const context = await requireSocietyActionContext(societyId, "ADMIN_SOCIETE");

    // Rôle contrôlé côté serveur (14/12/2026) : l'action est appelable directement, un rôle
    // hors liste (SUPER_ADMIN notamment) donnait l'accès super-administrateur à la plateforme.
    if (!ROLES_INVITATION_CONTACT.includes(role as RoleInvitationContact)) {
      return { success: false, error: "Rôle non autorisé pour une invitation" };
    }
    const roleInvite = role as RoleInvitationContact;

    // Récupérer le contact
    const contact = await prisma.contact.findFirst({
      where: { id: contactId, societyId },
    });
    if (!contact) return { success: false, error: "Contact introuvable" };
    if (!contact.email) return { success: false, error: "Le contact n'a pas d'adresse email" };

    const email = contact.email.toLowerCase();

    // Vérifier si un utilisateur existe déjà avec cet email
    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) {
      // Vérifier s'il est déjà associé à cette société
      const membership = await prisma.userSociety.findUnique({
        where: { userId_societyId: { userId: existing.id, societyId } },
      });
      if (membership) {
        return { success: false, error: "Cet utilisateur est déjà membre de cette société" };
      }
      // L'associer à la société
      await prisma.userSociety.create({
        data: { userId: existing.id, societyId, role: roleInvite },
      });
      await createAuditLog({
        societyId,
        userId: context.userId,
        action: "CREATE",
        entity: "UserSociety",
        entityId: existing.id,
        details: { email, role, source: "contact_invite" },
      });
      revalidatePath("/contacts");
      revalidatePath("/administration/utilisateurs");
      return { success: true, data: { userId: existing.id } };
    }

    // Créer un nouvel utilisateur avec un mot de passe temporaire
    // Aléa cryptographique (Math.random est prévisible)
    const tempPassword = randomBytes(12).toString("base64url") + "A1!";
    const passwordHash = await hash(tempPassword, 12);

    const user = await prisma.user.create({
      data: {
        email,
        name: contact.name,
        passwordHash,
      },
    });

    // L'associer à la société
    await prisma.userSociety.create({
      data: { userId: user.id, societyId, role: roleInvite },
    });

    // Envoyer l'email d'invitation
    await sendNewUserEmail({
      to: email,
      name: contact.name,
      email,
      password: tempPassword,
      appUrl: env.AUTH_URL,
    }).catch((err) => console.error("[inviteContactAsUser] email error", err));

    await createAuditLog({
      societyId,
      userId: context.userId,
      action: "CREATE",
      entity: "User",
      entityId: user.id,
      details: { email, role, source: "contact_invite", contactId },
    });

    revalidatePath("/contacts");
    revalidatePath("/administration/utilisateurs");
    return { success: true, data: { userId: user.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) return { success: false, error: error.message };
    if (error instanceof ForbiddenError) return { success: false, error: error.message };
    console.error("[inviteContactAsUser]", error);
    return { success: false, error: "Erreur lors de l'invitation" };
  }
}
