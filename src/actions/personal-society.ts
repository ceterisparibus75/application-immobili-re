"use server";

import { requireAuthenticatedActionContext } from "@/lib/action-auth";
import { UnauthenticatedActionError } from "@/lib/action-society";
import { prisma } from "@/lib/prisma";
import { createAuditLog } from "@/lib/audit";
import { checkSocietyLimit } from "@/lib/plan-limits";
import { checkProprietaireLinkable } from "@/lib/proprietaire-access";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { ActionResult } from "@/actions/society";
import { revalidateSocietyAnalytics } from "@/lib/revalidate-analytics";
import { resolveTrialPlan } from "@/lib/trial-plan";

const personalSocietySchema = z.object({
  siret: z
    .string()
    .regex(/^\d{14}$/, "Le SIRET doit contenir exactement 14 chiffres")
    .optional()
    .or(z.literal("")),
  addressLine1: z.string().optional().or(z.literal("")),
  postalCode: z.string().optional().or(z.literal("")),
  city: z.string().optional().or(z.literal("")),
  taxRegime: z.enum(["IS", "IR"]).optional().default("IR"),
  vatRegime: z.enum(["TVA", "FRANCHISE"]).optional().default("FRANCHISE"),
  fiscalRegime: z.enum(["MICRO_FONCIER", "REEL_FONCIER", "LMNP_MICRO_BIC", "LMNP_REEL", "LMP", "MEUBLE_TOURISME"]).optional(),
  proprietaireId: z.string().cuid().optional(),
});

export type PersonalSocietyInput = z.infer<typeof personalSocietySchema>;

/**
 * Cree une "societe" pour un proprietaire personne physique.
 * SIRET optionnel (utile pour les LMNP par exemple).
 * Utilise legalForm = PERSONNE_PHYSIQUE pour distinguer des vraies societes.
 */
export async function createPersonalSociety(
  input?: PersonalSocietyInput
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireAuthenticatedActionContext();

    const parsed = personalSocietySchema.safeParse(input ?? {});
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }
    const data = parsed.data;

    // Verifier la limite de societes du plan (comme createSociety)
    const socLimit = await checkSocietyLimit(context.userId);
    if (!socLimit.allowed) return { success: false, error: socLimit.message };

    // Rattachement uniquement a un Proprietaire de l'appelant (ou SUPER_ADMIN)
    if (data.proprietaireId) {
      const linkError = await checkProprietaireLinkable(context.userId, data.proprietaireId);
      if (linkError) return { success: false, error: linkError };
    }

    // Recuperer le profil utilisateur
    const user = await prisma.user.findUnique({
      where: { id: context.userId },
      select: {
        id: true,
        name: true,
        firstName: true,
        lastName: true,
        address: true,
        postalCode: true,
        ownerCity: true,
        phone: true,
        email: true,
        trialPlan: true,
      },
    });

    if (!user) {
      return { success: false, error: "Utilisateur introuvable" };
    }

    const ownerName = user.firstName && user.lastName
      ? `${user.firstName} ${user.lastName}`
      : user.name ?? "Proprietaire";

    // SIRET optionnel — null si non fourni
    const siret = data.siret?.trim() || null;

    // Verifier unicite SIRET si fourni
    if (siret) {
      const existingSiret = await prisma.society.findUnique({ where: { siret } });
      if (existingSiret) {
        return { success: false, error: "Ce SIRET est deja enregistre" };
      }
    }

    // Société, affectation et essai : tout ou rien.
    const society = await prisma.$transaction(async (tx) => {
      const created = await tx.society.create({
        data: {
          name: ownerName,
          legalForm: "PERSONNE_PHYSIQUE",
          naturalPersonLessor: true,
          siret,
          addressLine1: data.addressLine1?.trim() || user.address || "A completer",
          city: data.city?.trim() || user.ownerCity || "A completer",
          postalCode: data.postalCode?.trim() || user.postalCode || "00000",
          country: "France",
          taxRegime: data.taxRegime ?? "IR",
          vatRegime: data.vatRegime ?? "FRANCHISE",
          fiscalRegime: data.fiscalRegime ?? null,
          phone: user.phone ?? null,
          signatoryName: ownerName,
          ownerId: context.userId,
          proprietaireId: data.proprietaireId || null,
        },
      });

      await tx.userSociety.create({
        data: {
          userId: context.userId,
          societyId: created.id,
          role: "ADMIN_SOCIETE",
        },
      });

      // Abonnement d'essai implicite (14 jours) : plan choisi à
      // l'inscription honoré, consommé une seule fois (effacement
      // conditionnel, comme createSociety).
      const trialEnd = new Date();
      trialEnd.setDate(trialEnd.getDate() + 14);
      let trialPlan = resolveTrialPlan(user.trialPlan);
      if (user.trialPlan) {
        const claimed = await tx.user.updateMany({
          where: { id: context.userId, trialPlan: user.trialPlan },
          data: { trialPlan: null },
        });
        if (claimed.count === 0) trialPlan = "STARTER";
      }
      await tx.subscription.create({
        data: {
          societyId: created.id,
          planId: trialPlan,
          status: "TRIALING",
          trialStart: new Date(),
          trialEnd,
          trialUsed: true, // Marquer immédiatement pour bloquer un 2ème trial
        },
      });
      return created;
    });

    await createAuditLog({
      societyId: society.id,
      userId: context.userId,
      action: "CREATE",
      entity: "Society",
      entityId: society.id,
      details: { name: society.name, type: "PERSONNE_PHYSIQUE" },
    });

    revalidatePath("/", "layout");
    revalidatePath("/societes");
    revalidatePath("/dashboard");
    revalidateSocietyAnalytics(society.id);

    return { success: true, data: { id: society.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) {
      return { success: false, error: "Non authentifie" };
    }
    console.error("[createPersonalSociety]", error);
    return { success: false, error: "Erreur lors de la création de l'espace propriétaire" };
  }
}
