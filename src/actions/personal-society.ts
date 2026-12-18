"use server";

import { requireAuthenticatedActionContext } from "@/lib/action-auth";
import { UnauthenticatedActionError } from "@/lib/action-society";
import { prisma } from "@/lib/prisma";
import { createAuditLog } from "@/lib/audit";
import { checkSocietyLimit, willSocietyBeBillingExempt } from "@/lib/plan-limits";
import { newSocietySubscriptionData, reserveExemptSocietySlot, reserveOwnedSocietySlot, SocietyQuotaReachedError, BillingChangeInProgressError, EndOfPeriodConfirmationError } from "@/lib/society-subscription";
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
  input?: PersonalSocietyInput,
  options?: { acceptEndOfPeriodWarning?: boolean }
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

    // Rattachement uniquement a un Proprietaire de l'appelant (ou SUPER_ADMIN)
    if (data.proprietaireId) {
      const linkError = await checkProprietaireLinkable(context.userId, data.proprietaireId);
      if (linkError) return { success: false, error: linkError };
    }

    // Société qui sera exemptée de facturation (groupe mandataire) : décision « Laisser
    // passer » du 16/12/2026 — elle ne compte pas dans le quota et se crée même formule
    // complète. Sinon, quota de sociétés du propriétaire (modèle « un abonnement par
    // propriétaire ») : couverte tout de suite s'il reste une place, refus sinon ; sans
    // abonnement, une seule société à l'essai. Contrôle refait sous verrou dans la transaction.
    const billingExempt = await willSocietyBeBillingExempt(data.proprietaireId);
    if (!billingExempt) {
      const socLimit = await checkSocietyLimit(context.userId);
      if (!socLimit.allowed) return { success: false, error: socLimit.message };
      // Au-delà de la formule de l'état final (« Additionner, prévenir ») : accord requis.
      if (socLimit.endOfPeriodWarning && !options?.acceptEndOfPeriodWarning) {
        return { success: false, error: socLimit.endOfPeriodWarning, confirmationRequired: socLimit.endOfPeriodWarning };
      }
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

    // Société, affectation et fiche d'abonnement : tout ou rien, sous le verrou de
    // facturation du propriétaire avec le contrôle du quota refait dans la transaction
    // (fonction commune avec createSociety, relecture R12 point 2).
    const trialEnd = new Date();
    trialEnd.setDate(trialEnd.getDate() + 14);
    const society = await prisma.$transaction(async (tx) => {
      const slot = billingExempt
        ? await reserveExemptSocietySlot(tx, context.userId)
        : await reserveOwnedSocietySlot(tx, context.userId, checkSocietyLimit);
      // Relu sous le verrou : l'avertissement de fin de période doit avoir été accepté.
      if (slot.endOfPeriodWarning && !options?.acceptEndOfPeriodWarning) {
        throw new EndOfPeriodConfirmationError(slot.endOfPeriodWarning);
      }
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

      // Fiche d'abonnement : couverte par l'abonnement du propriétaire s'il reste une
      // place, sinon essai implicite de 14 jours (première société sans abonnement).
      // Essai : plan choisi à l'inscription honoré, consommé une seule fois
      // (effacement conditionnel, comme createSociety). Une société couverte par
      // l'abonnement n'ouvre pas d'essai : le plan choisi n'est pas consommé.
      const coveredBySubscription = slot.coveredBySubscription === true;
      let trialPlan = resolveTrialPlan(user.trialPlan);
      if (!coveredBySubscription && user.trialPlan) {
        const claimed = await tx.user.updateMany({
          where: { id: context.userId, trialPlan: user.trialPlan },
          data: { trialPlan: null },
        });
        if (claimed.count === 0) trialPlan = "STARTER";
      }
      await tx.subscription.create({
        data: newSocietySubscriptionData(created.id, coveredBySubscription, trialEnd, trialPlan),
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
    if (error instanceof EndOfPeriodConfirmationError) {
      return { success: false, error: error.message, confirmationRequired: error.message };
    }
    if (error instanceof SocietyQuotaReachedError || error instanceof BillingChangeInProgressError) {
      return { success: false, error: error.message };
    }
    console.error("[createPersonalSociety]", error);
    return { success: false, error: "Erreur lors de la création de l'espace propriétaire" };
  }
}
