"use server";

import { downloadSocietyStorageFile } from "@/lib/society-storage";
import { isSocietyStoragePath } from "@/lib/society-storage-path";
import { verifyDocumentMagicBytes, MAX_LOGO_UPLOAD_SIZE_BYTES } from "@/lib/document-upload-security";
import {
  getOptionalAuthenticatedActionContext,
  requireAuthenticatedActionContext,
} from "@/lib/action-auth";
import {
  getOptionalSocietyActionContext,
  requireSocietyActionContext,
  UnauthenticatedActionError,
} from "@/lib/action-society";
import { prisma } from "@/lib/prisma";
import { ForbiddenError } from "@/lib/permissions";
import { checkSocietyLimit, willSocietyBeBillingExempt } from "@/lib/plan-limits";
import { newSocietySubscriptionData, reserveExemptSocietySlot, reserveOwnedSocietySlot, SocietyQuotaReachedError, BillingChangeInProgressError, EndOfPeriodConfirmationError } from "@/lib/society-subscription";
import { createAuditLog } from "@/lib/audit";
import {
  BankChangedConcurrentlyError,
  CLEARED_PENDING,
  CURRENT_BANK_SELECT,
  bankWriteGuard,
  markBankAlertSent,
  maskedFromEncrypted,
  planBankChange,
  sendBankChangeAlerts,
  verifyUserPassword,
  type BankAlert,
} from "@/lib/bank-change";
import { alertBankNameChanged, recentAdminRefusal } from "@/lib/security-alerts";
import { checkProprietaireLinkable, isUserSuperAdmin } from "@/lib/proprietaire-access";
import {
  createSocietySchema,
  updateSocietySchema,
  type CreateSocietyInput,
  type UpdateSocietyInput,
} from "@/validations/society";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { ACTIVE_SOCIETY_COOKIE, ACTIVE_SOCIETY_COOKIE_OPTIONS } from "@/lib/active-society-cookie";
import { revalidateSocietyAnalytics } from "@/lib/revalidate-analytics";
import { resolveTrialPlan } from "@/lib/trial-plan";
import { defaultNaturalPersonLessor } from "@/lib/lessor-type";

export type ActionResult<T = void> = {
  success: boolean;
  data?: T;
  error?: string;
  /**
   * Avertissement à accepter avant de recommencer l'action avec l'option
   * `acceptEndOfPeriodWarning` (décision « Additionner, prévenir » du 17/12/2026 :
   * geste au-delà de la formule de l'état final). Même texte que `error`.
   */
  confirmationRequired?: string;
};

function isUniqueSiretViolation(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { code, meta } = error as { code?: string; meta?: { target?: unknown } };
  if (code !== "P2002") return false;
  const target = meta?.target;
  return Array.isArray(target) ? target.includes("siret") : String(target ?? "").includes("siret");
}

export async function createSociety(
  input: CreateSocietyInput,
  options?: { acceptEndOfPeriodWarning?: boolean }
): Promise<ActionResult<{ id: string }>> {
  try {
    const context = await requireAuthenticatedActionContext();

    const parsed = createSocietySchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }

    const data = parsed.data;

    if (data.logoUrl) return { success:false,error:"Ajoutez le logo après la création de la société." };
    // Rattachement à un Proprietaire : uniquement un Proprietaire de l'appelant
    // (droits de propriétaire, regroupement d'abonnement et exemption de
    // facturation en dépendent).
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

    // Vérifier que le SIRET n'existe pas déjà (si fourni)
    if (data.siret) {
      const existing = await prisma.society.findUnique({
        where: { siret: data.siret },
      });
      if (existing) {
        return { success: false, error: "Ce SIRET est déjà enregistré" };
      }
    }

    if (data.iban || data.bic) return { success: false, error: "Créez la société puis saisissez le RIB dans Modifier la société pour le soumettre à approbation." };

    // Société, affectation du créateur et essai : tout ou rien (audit A263).
    // Sans transaction, un échec de l'affectation laissait une société sans
    // membre ; une nouvelle tentative répondait alors « SIRET déjà enregistré ».
    // Les effets externes (journal, cookie, revalidation) suivent la validation.
    const trialEnd = new Date();
    trialEnd.setDate(trialEnd.getDate() + 14);
    const society = await prisma.$transaction(async (tx) => {
      // Verrou de facturation du propriétaire et contrôle du quota refait dans la
      // transaction (fonction commune avec createPersonalSociety) : deux créations
      // simultanées, ou une création pendant un changement de formule, ne dépassent pas
      // le quota. Le contrôle relu décide de la fiche d'abonnement.
      const slot = billingExempt
        ? await reserveExemptSocietySlot(tx, context.userId)
        : await reserveOwnedSocietySlot(tx, context.userId, checkSocietyLimit);
      // Relu sous le verrou : l'avertissement de fin de période doit avoir été accepté.
      if (slot.endOfPeriodWarning && !options?.acceptEndOfPeriodWarning) {
        throw new EndOfPeriodConfirmationError(slot.endOfPeriodWarning);
      }
      const created = await tx.society.create({
        data: {
          name: data.name,
          legalForm: data.legalForm,
          // Art. 10 (décision du 16/12/2026) : défaut déduit de la forme juridique.
          naturalPersonLessor: data.naturalPersonLessor ?? defaultNaturalPersonLessor(data.legalForm),
          siret: data.siret || null,
          vatNumber: data.vatNumber || null,
          addressLine1: data.addressLine1,
          addressLine2: data.addressLine2 || null,
          city: data.city,
          postalCode: data.postalCode,
          country: data.country,
          taxRegime: data.taxRegime,
          vatRegime: data.vatRegime,
          ibanEncrypted: null,
          bicEncrypted: null,
          bankName: data.bankName || null,
          accountantName: data.accountantName || null,
          accountantFirm: data.accountantFirm || null,
          accountantEmail: data.accountantEmail || null,
          accountantPhone: data.accountantPhone || null,
          invoicePrefix: data.invoicePrefix || null,
          legalMentions: data.legalMentions || null,
          phone: data.phone || null,
          shareCapital: data.shareCapital ?? null,
          signatoryName: data.signatoryName || null,
          ownerId: context.userId,
          proprietaireId: data.proprietaireId || null,
        },
      });

      // Assigner le créateur comme ADMIN_SOCIETE
      await tx.userSociety.create({
        data: {
          userId: context.userId,
          societyId: created.id,
          role: "ADMIN_SOCIETE",
        },
      });

      // Fiche d'abonnement de la société — aucun appel Stripe ici. Couverte par
      // l'abonnement du propriétaire s'il reste une place, sinon essai de 14 jours.
      // Essai : plan choisi à l'inscription honoré, consommé une seule fois :
      // lecture + effacement conditionnel dans la même transaction,
      // deux créations concurrentes ne peuvent pas le consommer deux fois.
      // Une société couverte n'ouvre pas d'essai : le plan choisi reste intact.
      const coveredBySubscription = slot.coveredBySubscription === true;
      let trialPlan = resolveTrialPlan(null);
      if (!coveredBySubscription) {
        const creator = await tx.user.findUnique({
          where: { id: context.userId },
          select: { trialPlan: true },
        });
        trialPlan = resolveTrialPlan(creator?.trialPlan);
        if (creator?.trialPlan) {
          const claimed = await tx.user.updateMany({
            where: { id: context.userId, trialPlan: creator.trialPlan },
            data: { trialPlan: null },
          });
          // Déjà consommé par une création concurrente : essai Starter.
          if (claimed.count === 0) trialPlan = "STARTER";
        }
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
      details: { name: society.name, siret: society.siret ?? undefined },
    });

    // La nouvelle société devient la société active (audit A266) : sans cela,
    // un utilisateur qui en a déjà plusieurs restait sur l'ancienne.
    (await cookies()).set(ACTIVE_SOCIETY_COOKIE, society.id, ACTIVE_SOCIETY_COOKIE_OPTIONS);

    revalidatePath("/", "layout");
    revalidatePath("/societes");
    revalidatePath("/dashboard");
    revalidateSocietyAnalytics(society.id);

    return { success: true, data: { id: society.id } };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) {
      return { success: false, error: error.message };
    }
    if (error instanceof EndOfPeriodConfirmationError) {
      return { success: false, error: error.message, confirmationRequired: error.message };
    }
    if (error instanceof SocietyQuotaReachedError || error instanceof BillingChangeInProgressError) {
      return { success: false, error: error.message };
    }
    // SIRET enregistré entre la vérification et l'écriture (contrainte unique).
    if (isUniqueSiretViolation(error)) {
      return { success: false, error: "Ce SIRET est déjà enregistré" };
    }
    console.error("[createSociety]", error);
    return { success: false, error: "Erreur lors de la création de la société" };
  }
}

export async function updateSociety(
  input: UpdateSocietyInput
): Promise<ActionResult<{ bankChangeEffectiveAt: string | null }>> {
  try {
    const parsed = updateSocietySchema.safeParse(input);
    if (!parsed.success) {
      return {
        success: false,
        error: parsed.error.errors.map((e) => e.message).join(", "),
      };
    }

    const { id, iban, bic, currentPassword, ...data } = parsed.data;

    const context = await requireSocietyActionContext(id, { minRole: "ADMIN_SOCIETE", module: "parametres", permission: "write" });

    if (data.logoUrl) {
      const existing = await prisma.society.findUnique({where:{id},select:{logoUrl:true}});
      if (existing?.logoUrl === data.logoUrl) delete data.logoUrl;
      else {
        const path = data.logoUrl;
        if (!isSocietyStoragePath(path,"logos",id)) return {success:false,error:"Logo hors société"};
        const mime = /\.png$/i.test(path) ? "image/png" : /\.webp$/i.test(path) ? "image/webp" :
          /\.jpe?g$/i.test(path) ? "image/jpeg" : null;
        const logo = await downloadSocietyStorageFile(path,id);
        if (!logo || logo.buffer.length > MAX_LOGO_UPLOAD_SIZE_BYTES || !verifyDocumentMagicBytes(logo.buffer,mime))
          return {success:false,error:"Contenu du logo invalide"};
      }
    }
    // Changement de Proprietaire : réservé au propriétaire actuel de la société
    // (ou SUPER_ADMIN), et seulement vers un Proprietaire de l'appelant. Sinon
    // un ADMIN_SOCIETE pourrait se rendre propriétaire définitif de la société.
    if (data.proprietaireId !== undefined) {
      const current = await prisma.society.findUnique({
        where: { id },
        select: { ownerId: true, proprietaireId: true, proprietaire: { select: { userId: true } } },
      });
      if (current?.proprietaireId !== data.proprietaireId) {
        const currentOwnerId = current?.proprietaire?.userId ?? current?.ownerId ?? null;
        const isOwner = currentOwnerId === context.userId;
        if (!isOwner && !(await isUserSuperAdmin(context.userId))) {
          return {
            success: false,
            error: "Seul le propriétaire de la société peut modifier son rattachement",
          };
        }
        const linkError = await checkProprietaireLinkable(context.userId, data.proprietaireId);
        if (linkError) return { success: false, error: linkError };
      }
    }

    const updateData: Record<string, unknown> = { ...data };

    // Coordonnées bancaires protégées (revue de sécurité du 20/12/2026, src/lib/bank-change.ts) :
    // mot de passe exigé, IBAN existant changé seulement après 48 h, alerte aux administrateurs.
    let bankAlert: BankAlert | null = null;
    let requestId = "";
    let earliest: Date | null = null;
    let bankData: Record<string, unknown> | null = null;
    let bankGuard: ReturnType<typeof bankWriteGuard> | null = null;
    // Nom de la banque : même mot de passe et alerte (relecture du 20/12/2026), sans délai.
    let bankNameChange: { oldName: string | null; newName: string | null } | null = null;
    if (data.bankName !== undefined) {
      const before = await prisma.society.findUnique({ where: { id }, select: { bankName: true } });
      const newName = data.bankName?.trim() || null;
      const oldName = before?.bankName?.trim() || null;
      // Toujours écrit nettoyé : une espace finale ne doit pas redemander le mot de passe.
      updateData.bankName = newName;
      if (oldName !== newName) bankNameChange = { oldName, newName };
    }
    const fields = ["legalMentions", "signatoryName"] as const;
    if (fields.some(field => data[field] !== undefined)) {
      const current = await prisma.society.findUnique({ where: { id }, select: { legalMentions: true, signatoryName: true } });
      if (!current) return { success: false, error: "Société introuvable" };
      for (const field of fields) {
        if ((data[field] || null) === (current[field] || null)) delete updateData[field];
      }
    }
    if (iban !== undefined || bic !== undefined || bankNameChange || fields.some(field => updateData[field] !== undefined)) {
      const passwordError = await verifyUserPassword(context.userId, currentPassword);
      if (passwordError) return { success: false, error: passwordError };
      // Administrateur ajouté depuis moins de 48 h : refus (le propriétaire n'est pas concerné).
      const recentRefusal = await recentAdminRefusal(context.userId, id);
      if (recentRefusal) return { success: false, error: recentRefusal };
    }
    if (iban !== undefined || bic !== undefined) {
      const current = await prisma.society.findUnique({
        where: { id },
        select: { name: true, ...CURRENT_BANK_SELECT },
      });
      if (!current) return { success: false, error: "Société introuvable" };
      bankGuard = bankWriteGuard(current);
      const plan = planBankChange(current, { iban, bic }, context.userId);
      if (plan.kind === "immediate") {
        bankData = { ...plan.data, ...CLEARED_PENDING };
        bankAlert = {
          holder: { kind: "society", id, label: current.name },
          event: "applied",
          oldIbanEncrypted: current.ibanEncrypted,
          newIbanEncrypted: plan.data.ibanEncrypted,
          effectiveAt: new Date(),
          actorUserId: context.userId,
        };
      } else if (plan.kind === "pending") {
        requestId = plan.data.pendingBankRequestId;
        bankData = { ...plan.data };
        bankAlert = {
          holder: { kind: "society", id, label: current.name },
          event: "pending",
          oldIbanEncrypted: current.ibanEncrypted,
          newIbanEncrypted: plan.data.pendingIbanEncrypted,
          effectiveAt: plan.data.pendingBankEffectiveAt,
          actorUserId: context.userId,
        };
      }
    }

    // Nettoyer les chaînes vides en null
    for (const key of Object.keys(updateData)) {
      if (updateData[key] === "") {
        updateData[key] = null;
      }
    }

    // Coordonnées écrites seulement si elles n'ont pas changé depuis la lecture.
    await prisma.$transaction(async (tx) => {
      await tx.society.update({ where: { id }, data: updateData });
      if (bankData && bankGuard) {
        const { count } = await tx.society.updateMany({ where: { id, ...bankGuard }, data: bankData });
        if (count !== 1) throw new BankChangedConcurrentlyError();
      }
    });

    await createAuditLog({
      societyId: id,
      userId: context.userId,
      action: "UPDATE",
      entity: "Society",
      entityId: id,
      details: {
        updatedFields: Object.keys(data),
        ...(bankAlert && {
          bankDetails: bankAlert.event === "pending" ? "CHANGE_PENDING_48H" : "SET",
          effectiveAt: bankAlert.effectiveAt?.toISOString() ?? null,
        }),
      },
    });
    if (bankNameChange) {
      await alertBankNameChanged({ societyId: id, ...bankNameChange, actorUserId: context.userId });
    }
    if (bankAlert) {
      const accepted = await sendBankChangeAlerts(bankAlert);
      // Sans alerte acceptée, la tâche horaire la renvoie et rien n'est appliqué avant.
      if (accepted > 0 && bankAlert.event === "pending" && bankAlert.effectiveAt) {
        earliest = await markBankAlertSent({ kind: "society", id }, bankAlert.effectiveAt, requestId);
      }
    }

    revalidatePath("/societes");
    revalidatePath(`/societes/${id}`);

    return {
      success: true,
      ...(bankAlert?.event === "pending" && {
        data: { bankChangeEffectiveAt: earliest?.toISOString() ?? null },
      }),
    };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) {
      return { success: false, error: error.message };
    }
    if (error instanceof ForbiddenError || error instanceof BankChangedConcurrentlyError) {
      return { success: false, error: error.message };
    }
    console.error("[updateSociety]", error);
    return { success: false, error: "Erreur lors de la mise à jour" };
  }
}

export async function getSocieties() {
  const context = await getOptionalAuthenticatedActionContext();
  if (!context) return [];

  const memberships = await prisma.userSociety.findMany({
    where: { userId: context.userId },
    include: {
      society: {
        select: {
          id: true,
          name: true,
          legalForm: true,
          siret: true,
          city: true,
          isActive: true,
          logoUrl: true,
          ownerId: true,
          isDemo: true,
        },
      },
    },
    orderBy: { society: { name: "asc" } },
  });

  const membershipIds = new Set(memberships.map((m) => m.societyId));

  // Include societies owned by user but without explicit membership
  const ownedWithoutMembership = await prisma.society.findMany({
    where: { ownerId: context.userId, id: { notIn: Array.from(membershipIds) } },
    select: { id: true, name: true, legalForm: true, siret: true, city: true, isActive: true, logoUrl: true, ownerId: true, isDemo: true },
    orderBy: { name: "asc" },
  });

  const fromMemberships = memberships.map((m) => ({
    ...m.society,
    role: m.role,
  }));

  const fromOwned = ownedWithoutMembership.map((s) => ({
    ...s,
    role: "ADMIN_SOCIETE" as const,
  }));

  return [...fromMemberships, ...fromOwned];
}

export async function getSocietyById(id: string) {
  if (!(await getOptionalSocietyActionContext(id, { module: "dashboard", permission: "read" }))) return null;

  const society = await prisma.society.findUnique({
    where: { id },
    // Jamais vers le navigateur (revue de sécurité du 20/12/2026) : IBAN/BIC chiffrés,
    // changement en attente chiffré, jetons OAuth de la plateforme agréée. Remplacés par
    // des indicateurs et l'IBAN masqué (BankSummary).
    omit: {
      ibanEncrypted: true,
      bicEncrypted: true,
      pendingIbanEncrypted: true,
      pendingBicEncrypted: true,
      pendingBankRequestedBy: true,
      pendingBankApprovedBy: true,
      pendingBankRequestId: true,
      pendingBankApprovalSociety: true,
      pendingBankAlertSentAt: true,
      paOAuthAccessToken: true,
      paOAuthRefreshToken: true,
    },
    include: {
      buildings: {
        select: {
          id: true,
          name: true,
          addressLine1: true,
          city: true,
          buildingType: true,
          _count: { select: { lots: true } },
        },
        orderBy: { name: "asc" },
      },
      _count: {
        select: {
          buildings: true,
          leases: true,
          tenants: true,
          invoices: true,
        },
      },
    },
  });
  if (!society) return null;
  const bank = await prisma.society.findUnique({
    where: { id },
    select: { ibanEncrypted: true, bicEncrypted: true, pendingIbanEncrypted: true, pendingBankEffectiveAt: true, pendingBankAlertSentAt: true },
  });
  return {
    ...society,
    bankSummary: {
      ibanMasked: maskedFromEncrypted(bank?.ibanEncrypted ?? null),
      hasBic: Boolean(bank?.bicEncrypted),
      pendingIbanMasked: bank?.pendingBankEffectiveAt ? maskedFromEncrypted(bank.pendingIbanEncrypted) : null,
      notificationAccepted: !!bank?.pendingBankAlertSentAt,
      pendingEffectiveAt: bank?.pendingBankEffectiveAt?.toISOString() ?? null,
    },
  };
}

/**
 * Annule le changement d'IBAN en attente de la société (tout administrateur, revue de
 * sécurité du 20/12/2026). Écriture conditionnée à la date d'effet lue : une application
 * concurrente l'emporte ou cède, jamais les deux.
 */
export async function cancelPendingSocietyBankChange(id: string): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(id, { minRole: "ADMIN_SOCIETE", module: "banque", permission: "write" });
    const current = await prisma.society.findUnique({
      where: { id },
      select: { name: true, ibanEncrypted: true, pendingIbanEncrypted: true, pendingBankEffectiveAt: true },
    });
    if (!current?.pendingBankEffectiveAt) return { success: false, error: "Aucun changement d'IBAN en attente" };
    const { count } = await prisma.society.updateMany({
      where: { id, pendingBankEffectiveAt: current.pendingBankEffectiveAt },
      data: CLEARED_PENDING,
    });
    if (count !== 1) return { success: false, error: "Le changement a déjà été appliqué ou annulé : rechargez la page." };
    await createAuditLog({
      societyId: id,
      userId: context.userId,
      action: "UPDATE",
      entity: "Society",
      entityId: id,
      details: { bankDetails: "CHANGE_CANCELLED" },
    });
    await sendBankChangeAlerts({
      holder: { kind: "society", id, label: current.name },
      event: "cancelled",
      oldIbanEncrypted: current.ibanEncrypted,
      newIbanEncrypted: current.pendingIbanEncrypted,
      effectiveAt: null,
      actorUserId: context.userId,
    });
    revalidatePath(`/societes/${id}`);
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError || error instanceof ForbiddenError) {
      return { success: false, error: error.message };
    }
    console.error("[cancelPendingSocietyBankChange]", error);
    return { success: false, error: "Erreur lors de l'annulation" };
  }
}

export async function deleteSociety(id: string): Promise<ActionResult> {
  try {
    const context = await requireSocietyActionContext(id, { minRole: "SUPER_ADMIN", module: "administration", permission: "delete" });

    // Vérifier qu'il n'y a pas de baux actifs
    const activeLeases = await prisma.lease.count({
      where: { societyId: id, status: "EN_COURS" },
    });
    if (activeLeases > 0) {
      return {
        success: false,
        error: `Impossible de supprimer : ${activeLeases} bail(aux) actif(s)`,
      };
    }

    // Soft delete : désactiver plutôt que supprimer. A564 (16/12/2026) : les
    // planifications de rapports de la société sont désactivées dans la même transaction
    // (elles envoyaient encore le PDF à des tiers) ; la tâche send-reports écarte en plus
    // toute société inactive. Aucun écran ne réactive une société ; une planification
    // remise en service rattrape l'échéance manquée de la période en cours et saute les
    // périodes antérieures (`updateReportSchedule`, `reactivationRunAt`).
    const deactivatedSchedules = await prisma.$transaction(async (tx) => {
      await tx.society.update({
        where: { id },
        data: { isActive: false },
      });
      const schedules = await tx.reportSchedule.updateMany({
        where: { societyId: id, isActive: true },
        data: { isActive: false },
      });
      return schedules.count;
    });

    await createAuditLog({
      societyId: id,
      userId: context.userId,
      action: "DELETE",
      entity: "Society",
      entityId: id,
      details: { reportSchedulesDeactivated: deactivatedSchedules },
    });

    revalidatePath("/societes");
    return { success: true };
  } catch (error) {
    if (error instanceof UnauthenticatedActionError) {
      return { success: false, error: error.message };
    }
    if (error instanceof ForbiddenError) {
      return { success: false, error: error.message };
    }
    console.error("[deleteSociety]", error);
    return { success: false, error: "Erreur lors de la suppression" };
  }
}
