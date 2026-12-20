"use server";

import {
  getOptionalAuthenticatedActionContext,
} from "@/lib/action-auth";
import { createAuditLog } from "@/lib/audit";
import { prisma } from "@/lib/prisma";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/actions/society";
import type { ProprietaireEntityType } from "@/generated/prisma/client";
import { isMandataireSiret, isUserSuperAdmin } from "@/lib/proprietaire-access";
import { ensureOwnerProprietaire } from "@/lib/proprietaire-migration";
import {
  BankChangedConcurrentlyError,
  CLEARED_PENDING,
  CURRENT_BANK_SELECT,
  bankWriteGuard,
  markBankAlertSent,
  maskedFromEncrypted,
  sendInvoiceIbanConsentAlerts,
  planBankChange,
  sendBankChangeAlerts,
  verifyUserPassword,
} from "@/lib/bank-change";

const MANDATAIRE_SIRET_REFUSE =
  "Ce SIRET est réservé au groupe mandataire de la plateforme et ne peut pas être utilisé";

// ── Types ──

export type ProprietaireListItem = {
  id: string;
  label: string;
  entityType: ProprietaireEntityType;
  firstName: string | null;
  lastName: string | null;
  companyName: string | null;
  legalForm: string | null;
  city: string | null;
  societyCount: number;
  createdAt: Date;
};

export type ProprietaireAssocie = {
  id: string;
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
  birthDate: Date | null;
  birthPlace: string | null;
  nationality: string | null;
  profession: string | null;
  share: string | null;
  role: string | null;
};

export type ProprietaireDetail = {
  id: string;
  label: string;
  entityType: ProprietaireEntityType;
  email: string | null;
  // Personne physique
  firstName: string | null;
  lastName: string | null;
  phone: string | null;
  birthDate: Date | null;
  birthPlace: string | null;
  address: string | null;
  postalCode: string | null;
  city: string | null;
  profession: string | null;
  nationality: string | null;
  // Personne morale
  companyName: string | null;
  legalForm: string | null;
  siret: string | null;
  siren: string | null;
  vatNumber: string | null;
  shareCapital: number | null;
  registrationCity: string | null;
  representativeName: string | null;
  representativeRole: string | null;
  // Coordonnées bancaires — IBAN/BIC NE SONT JAMAIS exposés en clair côté
  // client. On envoie uniquement un indicateur "renseigné ou non" pour
  // permettre à l'UI d'afficher "•••• renseigné".
  bankName: string | null;
  hasIban: boolean;
  hasBic: boolean;
  /** Date de l'accord pour imprimer l'IBAN sur les factures des locataires (usufruit). */
  invoiceIbanConsentAt: Date | null;
  /** IBAN actuel masqué (« FR76 •••• 0189 »), jamais en clair. */
  ibanMasked: string | null;
  /** Changement d'IBAN en attente (délai de 48 h), masqué. */
  pendingIbanMasked: string | null;
  pendingBankEffectiveAt: Date | null;
  pendingBankAlertSentAt?: Date | null;
  // Associés
  associes: ProprietaireAssocie[];
  /**
   * true si l'utilisateur courant est le propriétaire (ou SUPER_ADMIN) : seul
   * cas où les données sensibles (naissance, nationalité, banque, associés)
   * sont renvoyées et où la modification est permise. Les administrateurs
   * des sociétés rattachées n'ont qu'une vue réduite, en lecture seule.
   */
  canEdit: boolean;
};

export type AssocieInput = {
  id?: string;
  firstName: string;
  lastName: string;
  email?: string;
  phone?: string;
  birthDate?: string;
  birthPlace?: string;
  nationality?: string;
  profession?: string;
  share?: string;
  role?: string;
};

export type CreateProprietaireInput = {
  label: string;
  entityType?: ProprietaireEntityType;
  email?: string;
  // Personne physique
  firstName?: string;
  lastName?: string;
  phone?: string;
  birthDate?: string;
  birthPlace?: string;
  address?: string;
  postalCode?: string;
  city?: string;
  profession?: string;
  nationality?: string;
  // Personne morale
  companyName?: string;
  legalForm?: string;
  siret?: string;
  siren?: string;
  vatNumber?: string;
  shareCapital?: number;
  registrationCity?: string;
  representativeName?: string;
  representativeRole?: string;
  // Coordonnées bancaires (utilisées pour l'usufruitier en démembrement)
  bankName?: string;
  iban?: string; // brut, sera chiffré côté action
  bic?: string;  // brut, sera chiffré côté action
  /** Mot de passe de l'utilisateur, exigé dès que `iban` ou `bic` est envoyé. */
  currentPassword?: string;
  /**
   * Accord pour imprimer l'IBAN sur les factures des locataires des lots dont ce
   * propriétaire est usufruitier (décision du 20/12/2026). undefined = inchangé.
   */
  invoiceIbanConsent?: boolean;
  // Associés
  associes?: AssocieInput[];
};

export type UpdateProprietaireInput = CreateProprietaireInput & { id: string };

// ── Actions ──

export async function getProprietaires(): Promise<ActionResult<ProprietaireListItem[]>> {
  const context = await getOptionalAuthenticatedActionContext();
  if (!context) return { success: false, error: "Non authentifié" };

  const proprietaires = await prisma.proprietaire.findMany({
    where: {
      OR: [
        { userId: context.userId },
        {
          societies: {
            some: {
              userSocieties: {
                some: { userId: context.userId },
              },
            },
          },
        },
      ],
    },
    select: {
      id: true,
      label: true,
      entityType: true,
      firstName: true,
      lastName: true,
      companyName: true,
      legalForm: true,
      city: true,
      createdAt: true,
      _count: { select: { societies: true } },
    },
    orderBy: { createdAt: "asc" },
  });

  return {
    success: true,
    data: proprietaires.map((p) => ({
      id: p.id,
      label: p.label,
      entityType: p.entityType,
      firstName: p.firstName,
      lastName: p.lastName,
      companyName: p.companyName,
      legalForm: p.legalForm,
      city: p.city,
      societyCount: p._count.societies,
      createdAt: p.createdAt,
    })),
  };
}

export async function getProprietaire(proprietaireId: string): Promise<ActionResult<ProprietaireDetail>> {
  const context = await getOptionalAuthenticatedActionContext();
  if (!context) return { success: false, error: "Non authentifié" };

  const proprietaire = await prisma.proprietaire.findFirst({
    where: {
      id: proprietaireId,
      OR: [
        { userId: context.userId },
        {
          societies: {
            some: {
              userSocieties: {
                some: {
                  userId: context.userId,
                  role: { in: ["SUPER_ADMIN", "ADMIN_SOCIETE"] },
                },
              },
            },
          },
        },
      ],
    },
    select: {
      id: true,
      userId: true,
      label: true,
      entityType: true,
      email: true,
      firstName: true,
      lastName: true,
      phone: true,
      birthDate: true,
      birthPlace: true,
      address: true,
      postalCode: true,
      city: true,
      profession: true,
      nationality: true,
      companyName: true,
      legalForm: true,
      siret: true,
      siren: true,
      vatNumber: true,
      shareCapital: true,
      registrationCity: true,
      representativeName: true,
      representativeRole: true,
      bankName: true,
      ibanEncrypted: true,
      bicEncrypted: true,
      invoiceIbanConsentAt: true,
      pendingIbanEncrypted: true,
      pendingBankAlertSentAt: true,
      pendingBankEffectiveAt: true,
      associes: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
          phone: true,
          birthDate: true,
          birthPlace: true,
          nationality: true,
          profession: true,
          share: true,
          role: true,
        },
        orderBy: { createdAt: "asc" },
      },
    },
  });

  if (!proprietaire) return { success: false, error: "Propriétaire introuvable" };

  const canEdit =
    proprietaire.userId === context.userId || (await isUserSuperAdmin(context.userId));

  // Ne pas exposer les valeurs chiffrées au client ; ne renvoyer que des
  // booléens indiquant si l'IBAN/BIC sont renseignés.
  const {
    ibanEncrypted,
    bicEncrypted,
    pendingIbanEncrypted,
    pendingBankEffectiveAt,
    userId: _ownerId,
    ...rest
  } = proprietaire;
  void _ownerId;
  if (!canEdit) {
    // Administrateur d'une société rattachée, sans être le propriétaire :
    // données personnelles et bancaires masquées.
    return {
      success: true,
      data: {
        ...rest,
        birthDate: null,
        birthPlace: null,
        nationality: null,
        profession: null,
        bankName: null,
        hasIban: false,
        hasBic: false,
        invoiceIbanConsentAt: null,
        ibanMasked: null,
        pendingIbanMasked: null,
        pendingBankEffectiveAt: null,
        pendingBankAlertSentAt: null,
        associes: [],
        canEdit: false,
      },
    };
  }
  return {
    success: true,
    data: {
      ...rest,
      hasIban: Boolean(ibanEncrypted),
      hasBic: Boolean(bicEncrypted),
      ibanMasked: maskedFromEncrypted(ibanEncrypted),
      pendingIbanMasked: maskedFromEncrypted(pendingIbanEncrypted),
      pendingBankEffectiveAt,
      canEdit: true,
    },
  };
}

export async function createProprietaire(input: CreateProprietaireInput): Promise<ActionResult<{ id: string }>> {
  const context = await getOptionalAuthenticatedActionContext();
  if (!context) return { success: false, error: "Non authentifié" };

  if (!input.label?.trim()) {
    return { success: false, error: "Le libellé est obligatoire" };
  }

  // Le SIRET du groupe mandataire ouvre l'exemption de facturation : réservé
  // aux SUPER_ADMIN.
  if (isMandataireSiret(input.siret) && !(await isUserSuperAdmin(context.userId))) {
    return { success: false, error: MANDATAIRE_SIRET_REFUSE };
  }
  // Coordonnées bancaires jamais posées à la création (relecture du 20/12/2026) : elles
  // passent par la modification protégée (mot de passe, alerte). Sinon une session volée
  // créait un usufruitier à l'IBAN de l'attaquant sans contrôle.
  if (input.iban?.trim() || input.bic?.trim()) {
    return {
      success: false,
      error: "Renseignez l'IBAN après la création, depuis la fiche du propriétaire (mot de passe demandé).",
    };
  }

  const proprietaire = await prisma.proprietaire.create({
    data: {
      userId: context.userId,
      label: input.label.trim(),
      entityType: input.entityType ?? "PERSONNE_PHYSIQUE",
      email: input.email?.trim() || null,
      // Personne physique
      firstName: input.firstName?.trim() || null,
      lastName: input.lastName?.trim() || null,
      phone: input.phone?.trim() || null,
      birthDate: input.birthDate ? new Date(input.birthDate) : null,
      birthPlace: input.birthPlace?.trim() || null,
      address: input.address?.trim() || null,
      postalCode: input.postalCode?.trim() || null,
      city: input.city?.trim() || null,
      profession: input.profession?.trim() || null,
      nationality: input.nationality?.trim() || null,
      // Personne morale
      companyName: input.companyName?.trim() || null,
      legalForm: input.legalForm?.trim() || null,
      siret: input.siret?.trim() || null,
      siren: input.siren?.trim() || null,
      vatNumber: input.vatNumber?.trim() || null,
      shareCapital: input.shareCapital ?? null,
      registrationCity: input.registrationCity?.trim() || null,
      representativeName: input.representativeName?.trim() || null,
      representativeRole: input.representativeRole?.trim() || null,
      // Coordonnées bancaires (chiffrement AES-256)
      bankName: input.bankName?.trim() || null,
      // Associés
      ...(input.associes && input.associes.length > 0
        ? {
            associes: {
              create: input.associes.map((a) => ({
                firstName: a.firstName.trim(),
                lastName: a.lastName.trim(),
                email: a.email?.trim() || null,
                phone: a.phone?.trim() || null,
                birthDate: a.birthDate ? new Date(a.birthDate) : null,
                birthPlace: a.birthPlace?.trim() || null,
                nationality: a.nationality?.trim() || null,
                profession: a.profession?.trim() || null,
                share: a.share?.trim() || null,
                role: a.role?.trim() || null,
              })),
            },
          }
        : {}),
    },
  });

  revalidatePath("/proprietaire");
  return { success: true, data: { id: proprietaire.id } };
}

export async function updateProprietaire(input: UpdateProprietaireInput): Promise<ActionResult<void>> {
  const context = await getOptionalAuthenticatedActionContext();
  if (!context) return { success: false, error: "Non authentifié" };

  if (!input.label?.trim()) {
    return { success: false, error: "Le libellé est obligatoire" };
  }

  // Seul le propriétaire (créateur) ou un SUPER_ADMIN peut modifier la fiche :
  // un administrateur d'une société rattachée ne doit pas pouvoir réécrire
  // l'identité, le SIRET, l'IBAN ou les associés du propriétaire.
  const existing = await prisma.proprietaire.findUnique({
    where: { id: input.id },
    select: {
      id: true,
      userId: true,
      label: true,
      invoiceIbanConsentAt: true,
      bankName: true,
      ...CURRENT_BANK_SELECT,
      user: { select: { email: true } },
    },
  });
  const isSuperAdmin = await isUserSuperAdmin(context.userId);
  if (!existing || (existing.userId !== context.userId && !isSuperAdmin)) {
    return { success: false, error: "Propriétaire introuvable ou accès refusé" };
  }
  if (isMandataireSiret(input.siret) && !isSuperAdmin) {
    return { success: false, error: MANDATAIRE_SIRET_REFUSE };
  }
  if (input.invoiceIbanConsent !== undefined && typeof input.invoiceIbanConsent !== "boolean") {
    return { success: false, error: "Accord IBAN invalide" };
  }
  // Coordonnées bancaires protégées (revue de sécurité du 20/12/2026) : mot de passe,
  // IBAN existant changé après 48 h seulement, alerte au titulaire (src/lib/bank-change.ts).
  const bankInput = {
    ...(input.iban !== undefined && { iban: input.iban?.trim() ?? "" }),
    ...(input.bic !== undefined && { bic: input.bic?.trim() ?? "" }),
  };
  if (input.iban !== undefined || input.bic !== undefined) {
    const reauthError = await verifyUserPassword(context.userId, input.currentPassword);
    if (reauthError) return { success: false, error: reauthError };
  }
  const bankPlan = planBankChange(
    existing,
    bankInput,
    context.userId,
  );
  // Donner l'accord d'impression fait figurer l'IBAN du propriétaire sur les factures des
  // locataires : même protection qu'un changement d'IBAN (relecture du 20/12/2026).
  const givingConsent = input.invoiceIbanConsent === true && existing.invoiceIbanConsentAt === null;
  // Nom de la banque : même mot de passe (relecture du 20/12/2026).
  const bankNameChanging =
    input.bankName !== undefined && (input.bankName?.trim() || null) !== (existing.bankName?.trim() || null);
  if ((givingConsent || bankNameChanging) && input.iban === undefined && input.bic === undefined) {
    const reauthError = await verifyUserPassword(context.userId, input.currentPassword);
    if (reauthError) return { success: false, error: reauthError };
  }
  // Un changement différé ne touche pas encore l'IBAN : l'accord vaut pour l'IBAN actuel
  // et sera retiré à l'application du changement (applyDueBankChanges).
  const consentAt = nextInvoiceIbanConsentAt(
    bankPlan.kind === "immediate" ? input : { invoiceIbanConsent: input.invoiceIbanConsent },
    existing.invoiceIbanConsentAt,
  );

  // Mettre à jour le propriétaire ; coordonnées écrites seulement si inchangées depuis la lecture.
  const bankData =
    bankPlan.kind === "immediate"
      ? { ...bankPlan.data, ...CLEARED_PENDING }
      : bankPlan.kind === "pending"
        ? bankPlan.data
        : null;
  try {
    await prisma.$transaction(async (tx) => {
      if (bankData) {
        const { count } = await tx.proprietaire.updateMany({
          where: { id: input.id, ...bankWriteGuard(existing) },
          data: bankData,
        });
        if (count !== 1) throw new BankChangedConcurrentlyError();
      }
      await tx.proprietaire.update({
    where: { id: input.id },
    data: {
      label: input.label.trim(),
      entityType: input.entityType ?? undefined,
      email: input.email?.trim() || null,
      // Personne physique
      firstName: input.firstName?.trim() || null,
      lastName: input.lastName?.trim() || null,
      phone: input.phone?.trim() || null,
      birthDate: input.birthDate ? new Date(input.birthDate) : null,
      birthPlace: input.birthPlace?.trim() || null,
      address: input.address?.trim() || null,
      postalCode: input.postalCode?.trim() || null,
      city: input.city?.trim() || null,
      profession: input.profession?.trim() || null,
      nationality: input.nationality?.trim() || null,
      // Personne morale
      companyName: input.companyName?.trim() || null,
      legalForm: input.legalForm?.trim() || null,
      siret: input.siret?.trim() || null,
      siren: input.siren?.trim() || null,
      vatNumber: input.vatNumber?.trim() || null,
      shareCapital: input.shareCapital ?? null,
      registrationCity: input.registrationCity?.trim() || null,
      representativeName: input.representativeName?.trim() || null,
      representativeRole: input.representativeRole?.trim() || null,
      // Coordonnées bancaires — undefined = ne pas toucher, null/string = mettre à jour
      ...(input.bankName !== undefined && { bankName: input.bankName?.trim() || null }),
      // Accord IBAN sur les factures (règle : nextInvoiceIbanConsentAt).
      ...(consentAt !== undefined && { invoiceIbanConsentAt: consentAt }),
    },
  });
    });
  } catch (error) {
    if (error instanceof BankChangedConcurrentlyError) return { success: false, error: error.message };
    throw error;
  }

  // Preuve de l'accord IBAN (pose, retrait, annulation par changement d'IBAN) : journal
  // d'audit de chaque société du propriétaire, dont les factures portent cet IBAN.
  const consentBefore = existing.invoiceIbanConsentAt?.getTime() ?? null;
  const consentAfter = consentAt === undefined ? consentBefore : consentAt?.getTime() ?? null;
  if (consentAfter !== consentBefore) {
    const societies = await prisma.society.findMany({ where: { proprietaireId: input.id }, select: { id: true } });
    for (const society of societies) {
      await createAuditLog({
        societyId: society.id,
        userId: context.userId,
        action: "UPDATE",
        entity: "Proprietaire",
        entityId: input.id,
        details: {
          event: consentAfter === null ? "INVOICE_IBAN_CONSENT_WITHDRAWN" : "INVOICE_IBAN_CONSENT_GIVEN",
          at: consentAt ? consentAt.toISOString() : null,
          ibanChanged: bankPlan.kind === "immediate" && input.iban !== undefined,
        },
      });
    }
  }

  if (bankPlan.kind !== "none") {
    const societies = await prisma.society.findMany({ where: { proprietaireId: input.id }, select: { id: true } });
    for (const society of societies) {
      await createAuditLog({
        societyId: society.id,
        userId: context.userId,
        action: "UPDATE",
        entity: "Proprietaire",
        entityId: input.id,
        details: {
          event: bankPlan.kind === "pending" ? "BANK_DETAILS_CHANGE_REQUESTED" : "BANK_DETAILS_SET",
          effectiveAt: bankPlan.kind === "pending" ? bankPlan.data.pendingBankEffectiveAt.toISOString() : null,
        },
      });
    }
    const accepted = await sendBankChangeAlerts({
      holder: { kind: "proprietaire", id: input.id, label: existing.label, ownerEmail: existing.user?.email ?? null },
      event: bankPlan.kind === "pending" ? "pending" : "applied",
      oldIbanEncrypted: existing.ibanEncrypted,
      newIbanEncrypted: bankPlan.kind === "pending" ? bankPlan.data.pendingIbanEncrypted : bankPlan.data.ibanEncrypted,
      effectiveAt: bankPlan.kind === "pending" ? bankPlan.data.pendingBankEffectiveAt : new Date(),
      actorUserId: context.userId,
    });
    if (accepted > 0 && bankPlan.kind === "pending") {
      await markBankAlertSent({ kind: "proprietaire", id: input.id }, bankPlan.data.pendingBankEffectiveAt, bankPlan.data.pendingBankRequestId);
    }
  }

  // Accord d'impression posé : les administrateurs des sociétés concernées sont prévenus.
  if (consentBefore === null && consentAfter !== null) {
    await sendInvoiceIbanConsentAlerts({
      proprietaireId: input.id,
      label: existing.label,
      ownerEmail: existing.user?.email ?? null,
      ibanEncrypted: bankPlan.kind === "immediate" ? bankPlan.data.ibanEncrypted : existing.ibanEncrypted,
      actorUserId: context.userId,
    });
  }

  // Gérer les associés si fournis
  if (input.associes !== undefined) {
    // Récupérer les associés existants
    const existingAssocies = await prisma.proprietaireAssocie.findMany({
      where: { proprietaireId: input.id },
      select: { id: true },
    });
    const existingIds = new Set(existingAssocies.map((a) => a.id));
    const inputIds = new Set(input.associes.filter((a) => a.id).map((a) => a.id!));

    // Supprimer les associés qui ne sont plus dans la liste
    const toDelete = [...existingIds].filter((id) => !inputIds.has(id));
    if (toDelete.length > 0) {
      await prisma.proprietaireAssocie.deleteMany({
        where: { id: { in: toDelete } },
      });
    }

    // Créer ou mettre à jour les associés
    for (const associe of input.associes) {
      if (associe.id && existingIds.has(associe.id)) {
        // Mise à jour
        await prisma.proprietaireAssocie.update({
          where: { id: associe.id },
          data: {
            firstName: associe.firstName.trim(),
            lastName: associe.lastName.trim(),
            email: associe.email?.trim() || null,
            phone: associe.phone?.trim() || null,
            birthDate: associe.birthDate ? new Date(associe.birthDate) : null,
            birthPlace: associe.birthPlace?.trim() || null,
            nationality: associe.nationality?.trim() || null,
            profession: associe.profession?.trim() || null,
            share: associe.share?.trim() || null,
            role: associe.role?.trim() || null,
          },
        });
      } else {
        // Création
        await prisma.proprietaireAssocie.create({
          data: {
            proprietaireId: input.id,
            firstName: associe.firstName.trim(),
            lastName: associe.lastName.trim(),
            email: associe.email?.trim() || null,
            phone: associe.phone?.trim() || null,
            birthDate: associe.birthDate ? new Date(associe.birthDate) : null,
            birthPlace: associe.birthPlace?.trim() || null,
            nationality: associe.nationality?.trim() || null,
            profession: associe.profession?.trim() || null,
            share: associe.share?.trim() || null,
            role: associe.role?.trim() || null,
          },
        });
      }
    }
  }

  revalidatePath("/proprietaire");
  return { success: true };
}

/** Annule un changement d'IBAN en attente (titulaire de la fiche ou super-administrateur). */
export async function cancelPendingProprietaireBankChange(proprietaireId: string): Promise<ActionResult<void>> {
  const context = await getOptionalAuthenticatedActionContext();
  if (!context) return { success: false, error: "Non authentifié" };
  const existing = await prisma.proprietaire.findUnique({
    where: { id: proprietaireId },
    select: {
      id: true,
      userId: true,
      label: true,
      ibanEncrypted: true,
      pendingIbanEncrypted: true,
      pendingBankEffectiveAt: true,
      user: { select: { email: true } },
    },
  });
  if (!existing || (existing.userId !== context.userId && !(await isUserSuperAdmin(context.userId)))) {
    return { success: false, error: "Propriétaire introuvable ou accès refusé" };
  }
  if (!existing.pendingBankEffectiveAt) {
    return { success: false, error: "Aucun changement d'IBAN en attente" };
  }
  const { count } = await prisma.proprietaire.updateMany({
    where: { id: proprietaireId, pendingBankEffectiveAt: existing.pendingBankEffectiveAt },
    data: CLEARED_PENDING,
  });
  if (count !== 1) {
    return { success: false, error: "Le changement d'IBAN a déjà été appliqué ou annulé : rechargez la page." };
  }
  const societies = await prisma.society.findMany({ where: { proprietaireId }, select: { id: true } });
  for (const society of societies) {
    await createAuditLog({
      societyId: society.id,
      userId: context.userId,
      action: "UPDATE",
      entity: "Proprietaire",
      entityId: proprietaireId,
      details: { event: "BANK_DETAILS_CHANGE_CANCELLED" },
    });
  }
  await sendBankChangeAlerts({
    holder: { kind: "proprietaire", id: proprietaireId, label: existing.label, ownerEmail: existing.user?.email ?? null },
    event: "cancelled",
    oldIbanEncrypted: existing.ibanEncrypted,
    newIbanEncrypted: existing.pendingIbanEncrypted,
    effectiveAt: null,
    actorUserId: context.userId,
  });
  revalidatePath("/proprietaire");
  return { success: true };
}

export async function deleteProprietaire(proprietaireId: string): Promise<ActionResult<void>> {
  const context = await getOptionalAuthenticatedActionContext();
  if (!context) return { success: false, error: "Non authentifié" };

  const proprietaire = await prisma.proprietaire.findFirst({
    where: { id: proprietaireId, userId: context.userId },
    select: { id: true, _count: { select: { societies: true } } },
  });

  if (!proprietaire) return { success: false, error: "Propriétaire introuvable" };
  if (proprietaire._count.societies > 0) {
    return { success: false, error: "Impossible de supprimer un propriétaire ayant des sociétés rattachées" };
  }

  await prisma.proprietaire.delete({ where: { id: proprietaireId } });

  revalidatePath("/proprietaire");
  return { success: true };
}

/**
 * Migre les sociétés existantes (liées par ownerId) vers un Proprietaire.
 * Crée un Proprietaire par défaut si l'utilisateur n'en a pas encore.
 * Server Function : revalide `/proprietaire`. Pendant le rendu d'une page, appeler
 * `ensureOwnerProprietaire` (src/lib/proprietaire-migration.ts), sans revalidation (A286).
 */
export async function migrateOwnerToProprietaire(): Promise<ActionResult<{ proprietaireId: string }>> {
  const context = await getOptionalAuthenticatedActionContext();
  if (!context) return { success: false, error: "Non authentifié" };

  const { proprietaireId } = await ensureOwnerProprietaire(context.userId);

  revalidatePath("/proprietaire");
  return { success: true, data: { proprietaireId } };
}

/**
 * Récupère les propriétaires avec leurs sociétés pour la navigation
 */
export async function getProprietairesWithSocieties(): Promise<ActionResult<{
  id: string;
  label: string;
  displayName: string;
  entityType: string;
  legalForm: string | null;
  societies: { id: string; name: string; legalForm: string; city: string; isActive: boolean; logoUrl: string | null }[];
}[]>> {
  const context = await getOptionalAuthenticatedActionContext();
  if (!context) return { success: false, error: "Non authentifié" };

  // Auto-migration : créer le propriétaire et rattacher les sociétés si nécessaire
  const existingProprietaire = await prisma.proprietaire.findFirst({
    where: { userId: context.userId },
    select: { id: true },
  });
  if (!existingProprietaire) {
    // Vérifier si l'utilisateur a des sociétés sans propriétaire
    const orphanSocieties = await prisma.society.findMany({
      where: { ownerId: context.userId, proprietaireId: null },
      select: { id: true },
    });
    if (orphanSocieties.length > 0) {
      // Lecture de navigation : création sans revalidation (A286).
      await ensureOwnerProprietaire(context.userId);
    }
  } else {
    // Si le propriétaire existe mais des sociétés ne sont pas rattachées
    const orphans = await prisma.society.findMany({
      where: { ownerId: context.userId, proprietaireId: null },
      select: { id: true },
    });
    if (orphans.length > 0) {
      await prisma.society.updateMany({
        where: { ownerId: context.userId, proprietaireId: null },
        data: { proprietaireId: existingProprietaire.id },
      });
    }
  }

  // Inclure les propriétaires créés par l'utilisateur OU accessibles via une société
  const proprietaires = await prisma.proprietaire.findMany({
    where: {
      OR: [
        { userId: context.userId },
        {
          societies: {
            some: {
              userSocieties: {
                some: { userId: context.userId },
              },
            },
          },
        },
      ],
    },
    select: {
      id: true,
      label: true,
      entityType: true,
      firstName: true,
      lastName: true,
      companyName: true,
      legalForm: true,
      userId: true,
      societies: {
        select: {
          id: true, name: true, legalForm: true, city: true, isActive: true, logoUrl: true,
          userSocieties: { where: { userId: context.userId }, select: { id: true } },
        },
        orderBy: { name: "asc" },
      },
    },
    orderBy: { createdAt: "asc" },
  });

  return {
    success: true,
    data: proprietaires.map((p) => ({
      id: p.id,
      label: p.label,
      displayName: p.entityType === "PERSONNE_MORALE"
        ? (p.companyName ?? p.label)
        : [p.firstName, p.lastName].filter(Boolean).join(" ") || p.label,
      entityType: p.entityType,
      legalForm: p.legalForm,
      // Un membre d'une société du groupe qui n'est pas le propriétaire ne voit
      // que les sociétés dont il est lui-même membre.
      societies: p.societies
        .filter((soc) => p.userId === context.userId || (soc.userSocieties?.length ?? 0) > 0)
        .map((soc) => ({
          id: soc.id, name: soc.name, legalForm: soc.legalForm, city: soc.city,
          isActive: soc.isActive, logoUrl: soc.logoUrl,
        })),
    })),
  };
}

/**
 * Date d'accord IBAN à enregistrer (`undefined` = inchangée). Règle (relecture du
 * 20/12/2026) : l'accord vaut pour un IBAN donné — changer l'IBAN l'annule, sauf si
 * l'accord est redonné dans le même envoi (nouvelle date) ; un accord redonné sans
 * changement d'IBAN garde la date d'origine ; un retrait l'efface.
 */
function nextInvoiceIbanConsentAt(
  input: { iban?: string; invoiceIbanConsent?: boolean },
  current: Date | null,
): Date | null | undefined {
  const ibanChanging = input.iban !== undefined;
  if (input.invoiceIbanConsent === false) return null;
  if (input.invoiceIbanConsent === true) return ibanChanging ? new Date() : current ?? new Date();
  return ibanChanging ? null : undefined;
}
