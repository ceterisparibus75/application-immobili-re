// Service commun de création de bail (audit Codex du 16/12/2026, A210 à A215).
//
// Utilisé par les quatre parcours qui créent un bail : bail rapide
// (`createLease`), bail complet (`createFullLease`), import PDF
// (`importFromPdf`) et données de démonstration (`/api/onboarding/demo`).
// Pas de "use server" : module serveur ordinaire.
//
// Étapes, dans cet ordre :
//  1. `prepareLeaseCreation` (hors transaction) : abonnement actif
//     (`checkSubscriptionActive`, couverture par le propriétaire comprise), contrôles
//     légaux bloquants (`getLeaseLegalIssues`, forme juridique du bailleur),
//     dates (`computeLeaseEndDate`), plafond de lots du plan si un lot est
//     créé (`getLotQuota`, plan effectif du groupe).
//  2. `createLeaseInTransaction` (dans la transaction de l'appelant) :
//     immeuble et lot éventuellement créés (plafond recompté sous verrou
//     consultatif `lot-limit:<société>`, comme l'import en masse — A86),
//     lots secondaires de la société (autre immeuble que le lot principal :
//     refusé sauf `allowMultiBuilding` — A213), verrou de ligne sur tous les
//     lots puis contrôle d'occupation (`lockLotsForUpdate`,
//     `lotsOccupiedByOtherLeases` — A91, A211), locataire existant actif ou
//     créé, bail (TVA et honoraires tels que saisis), historique du
//     titulaire, `LeaseLot` (principal + secondaires) et statut des lots.
//     Le numéro de bail est attribué juste avant la création du bail, dans la
//     transaction (`allocateLeaseNumber`, `src/lib/lease-numbering.ts`, seul
//     point d'attribution) : deux créations simultanées ont deux numéros
//     distincts et une création annulée rend son numéro.
//  3. `recordLeaseCreationAudit` après validation de la transaction.
//
// `createLeaseWithService` enchaîne les trois étapes dans une transaction
// unique ; la démonstration appelle les étapes elle-même pour créer ses
// autres données dans la même transaction.

import { assertNoBillingChangeForSociety, BillingChangeInProgressError } from "@/lib/society-subscription";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { cleanLotNumber, findLotWithSameNumber } from "@/lib/lot-number";
import { emitWebhookEvent } from "@/lib/webhooks/delivery";
import { leaseSelect, serializeLease } from "@/lib/public-api/serializers";
import { addUtcMonthsClamped } from "@/lib/date-months";
import { checkSubscriptionActive, getLotQuota, lotEndOfPeriodWarning } from "@/lib/plan-limits";
import { lockLotsForUpdate, lotsOccupiedByOtherLeases } from "@/lib/lot-availability";
import { createAuditLog } from "@/lib/audit";
import { getLeaseLegalIssues } from "@/validations/lease-legal";
import { allocateLeaseNumber } from "@/lib/lease-numbering";
import { shareLockTenant, TENANT_LOCK_TX_OPTIONS } from "@/lib/tenant-locks";
import { normalizeIsFurnished } from "@/lib/lease-furnished";
import type {
  BuildingType,
  LotType,
  LeaseType,
  LeaseDestination,
  PaymentFrequency,
  IndexType,
  IndexationRegime,
  RevisionDateBasis,
  TenantEntityType,
  ManagementFeeType,
  ManagementFeeBasis,
} from "@/generated/prisma/client";

/** Refus métier, message affichable tel quel à l'utilisateur. */
export class LeaseCreationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LeaseCreationError";
  }
}

/**
 * Lot créé avec le bail au-delà de la formule de l'état final (décision « Prévenir
 * aussi » du 17/12/2026) : l'écran affiche l'avertissement et relance avec
 * `acceptEndOfPeriodWarning` (`confirmationRequired` de l'action).
 */
export class LeaseEndOfPeriodConfirmationError extends LeaseCreationError {
  constructor(message: string) {
    super(message);
    this.name = "LeaseEndOfPeriodConfirmationError";
  }
}

export type LeaseCreationSource = "BAIL_RAPIDE" | "BAIL_COMPLET" | "IMPORT_PDF" | "DEMONSTRATION";

/**
 * Date de fin d'un bail — convention unique (A212) : début + durée en mois,
 * bornée au dernier jour du mois cible, calculée en UTC sur la date civile
 * saisie (minuit UTC). Bail de 3 ans du 01/01/2026 → 01/01/2029 (date
 * d'échéance, convention suivie par les baux existants et par `lease-term.ts`) ;
 * bail d'un mois du 31/01/2026 → 28/02/2026 (et non le 03/03 de `setMonth`).
 */
export function computeLeaseEndDate(startDate: Date, durationMonths: number): Date {
  return addUtcMonthsClamped(startDate, durationMonths);
}

export type NewBuildingInput = {
  name: string;
  addressLine1: string;
  city: string;
  postalCode: string;
  buildingType: BuildingType;
  country?: string;
};

export type NewLotInput = {
  number: string;
  lotType: LotType;
  area: number;
  floor?: string | null;
  position?: string | null;
  description?: string | null;
  dpeClass?: string | null;
};

export type NewTenantInput = {
  entityType: TenantEntityType;
  email: string;
  phone?: string | null;
  mobile?: string | null;
  companyName?: string | null;
  companyLegalForm?: string | null;
  siret?: string | null;
  legalRepName?: string | null;
  legalRepTitle?: string | null;
  legalRepEmail?: string | null;
  legalRepPhone?: string | null;
  firstName?: string | null;
  lastName?: string | null;
};

/** Conditions du bail, déjà validées par l'appelant (schéma Zod ou contrôles de l'import). */
export type LeaseTermsInput = {
  leaseType: LeaseType;
  destination?: LeaseDestination | null;
  leaseTemplateId?: string | null;
  /** Date civile « AAAA-MM-JJ » ou date. */
  startDate: string | Date;
  durationMonths: number;
  baseRentHT: number;
  depositAmount: number;
  paymentFrequency: PaymentFrequency;
  billingTerm?: "A_ECHOIR" | "ECHU" | null;
  vatApplicable: boolean;
  vatRate: number;
  indexType?: IndexType | null;
  baseIndexValue?: number | null;
  baseIndexQuarter?: string | null;
  indexationRegime?: IndexationRegime | null;
  tenantIsSme?: boolean | null;
  comparisonIndexMode?: string | null;
  indexationUpOnly?: boolean | null;
  indexationFloorPct?: number | null;
  indexationCapPct?: number | null;
  revisionFrequency?: number | null;
  revisionDateBasis?: RevisionDateBasis | null;
  revisionCustomMonth?: number | null;
  revisionCustomDay?: number | null;
  fixedAnnualIndexationRate?: number | null;
  /** Mode d'application du taux fixe (A194) : par révision (défaut) ou par année écoulée. */
  fixedRateMode?: "PAR_REVISION" | "PAR_AN" | null;
  /** Colocation, sous-location : logement meublé ; null = inconnu (décision du 16/12/2026). */
  isFurnished?: boolean | null;
  billingAnchorMonth?: number | null;
  billingAnchorDay?: number | null;
  rentFreeMonths?: number | null;
  entryFee?: number | null;
  tenantWorksClauses?: string | null;
  isThirdPartyManaged?: boolean | null;
  managingContactId?: string | null;
  managementFeeType?: ManagementFeeType | null;
  managementFeeValue?: number | null;
  managementFeeBasis?: ManagementFeeBasis | null;
  managementFeeVatRate?: number | null;
};

export type LeaseCreationRequest = {
  societyId: string;
  /** Utilisateur à l'origine (journal d'audit) ; null seulement sans utilisateur réel. */
  actorUserId: string | null;
  source: LeaseCreationSource;
  /** Immeuble du lot principal : obligatoire si le lot principal est créé. */
  building?: { existingId: string } | { create: NewBuildingInput };
  primaryLot: { existingId: string } | { create: NewLotInput };
  secondaryLotIds?: string[];
  /** Choix explicite (case à cocher) : lots secondaires d'un autre immeuble que le lot principal. */
  allowMultiBuilding?: boolean;
  tenant: { existingId: string } | { create: NewTenantInput };
  terms: LeaseTermsInput;
};

export type PreparedLeaseCreation = {
  request: LeaseCreationRequest;
  startDate: Date;
  endDate: Date;
  /** Attribuer un numéro de bail dans la transaction de création (oui par défaut). */
  assignLeaseNumber: boolean;
  /** Plafond de lots à recompter sous verrou si un lot est créé ; null = pas de plafond. */
  maxLots: number | null;
  planName: string | null;
  legalWarnings: string[];
};

export type LeaseCreationResult = {
  leaseId: string;
  /** Numéro attribué dans la transaction ; null si la numérotation a été écartée. */
  leaseNumber: string | null;
  buildingId: string;
  lotId: string;
  lotIds: string[];
  buildingIds: string[];
  tenantId: string;
  createdLot: boolean;
  createdBuilding: boolean;
  createdTenant: boolean;
  warnings: string[];
};

const AUDIT_SOURCE: Record<LeaseCreationSource, string> = {
  BAIL_RAPIDE: "bail_rapide",
  BAIL_COMPLET: "bail_complet",
  IMPORT_PDF: "pdf_import",
  DEMONSTRATION: "demonstration",
};

function lotLimitMessage(maxLots: number, planName: string | null): string {
  return `Limite de ${maxLots} lots atteinte pour le plan ${planName ?? "actuel"}. Passez au plan supérieur.`;
}

function toStartDate(value: string | Date): Date {
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (Number.isNaN(date.getTime())) throw new LeaseCreationError("Date de début du bail invalide");
  return date;
}

/** Étape 1, hors transaction : abonnement, contrôles légaux, dates, plafond de lots (le numéro est attribué à l'étape 2). */
export async function prepareLeaseCreation(
  request: LeaseCreationRequest,
  options: { assignLeaseNumber?: boolean; acceptEndOfPeriodWarning?: boolean } = {},
): Promise<PreparedLeaseCreation> {
  const { societyId, terms } = request;

  const subscription = await checkSubscriptionActive(societyId);
  if (!subscription.active) {
    throw new LeaseCreationError(subscription.message ?? "Abonnement inactif : création impossible.");
  }

  const society = await prisma.society.findFirst({
    where: { id: societyId },
    select: { legalForm: true, naturalPersonLessor: true },
  });
  const legal = getLeaseLegalIssues({
    leaseType: terms.leaseType,
    baseRentHT: terms.baseRentHT,
    depositAmount: terms.depositAmount ?? 0,
    durationMonths: terms.durationMonths,
    paymentFrequency: terms.paymentFrequency,
    billingTerm: terms.billingTerm ?? "A_ECHOIR",
    vatApplicable: terms.vatApplicable,
    landlordLegalForm: society?.legalForm ?? null,
    landlordNaturalPerson: society?.naturalPersonLessor ?? null,
    isFurnished: terms.isFurnished ?? null,
  });
  if (legal.errors.length > 0) throw new LeaseCreationError(legal.errors.join(" "));

  const startDate = toStartDate(terms.startDate);
  const endDate = computeLeaseEndDate(startDate, terms.durationMonths);

  let maxLots: number | null = null;
  let planName: string | null = null;
  if ("create" in request.primaryLot) {
    const quota = await getLotQuota(societyId);
    if (quota.limited) {
      maxLots = quota.maxLots;
      planName = quota.planName;
      if (quota.remaining <= 0) throw new LeaseCreationError(lotLimitMessage(quota.maxLots, quota.planName));
    }
    // Lot au-delà de la formule de l'état final (contrat à résiliation programmée simulé
    // terminé) : accord requis, comme pour les autres créations de lots (« Prévenir aussi »).
    if (!options.acceptEndOfPeriodWarning) {
      const warning = await lotEndOfPeriodWarning(societyId);
      if (warning) throw new LeaseEndOfPeriodConfirmationError(warning);
    }
  }

  const assignLeaseNumber = options.assignLeaseNumber !== false;

  return { request, startDate, endDate, assignLeaseNumber, maxLots, planName, legalWarnings: legal.warnings };
}

/** Étape 2, dans la transaction de l'appelant : création atomique sous verrous. */
export async function createLeaseInTransaction(
  tx: Prisma.TransactionClient,
  prepared: PreparedLeaseCreation,
): Promise<LeaseCreationResult> {
  const { request, startDate, endDate } = prepared;
  const { societyId, terms } = request;

  // 1. Immeuble du lot principal.
  let buildingId: string | null = null;
  let createdBuilding = false;
  if (request.building && "create" in request.building) {
    const b = request.building.create;
    const building = await tx.building.create({
      data: {
        societyId,
        name: b.name,
        addressLine1: b.addressLine1,
        city: b.city,
        postalCode: b.postalCode,
        buildingType: b.buildingType,
        ...(b.country ? { country: b.country } : {}),
      },
    });
    buildingId = building.id;
    createdBuilding = true;
  } else if (request.building) {
    const existing = await tx.building.findFirst({
      where: { id: request.building.existingId, societyId },
      select: { id: true },
    });
    if (!existing) throw new LeaseCreationError("Immeuble introuvable dans cette société");
    buildingId = existing.id;
  }

  // 2. Lots : lot principal créé ou existant, lots secondaires existants de la société.
  const secondaryLotIds = Array.from(
    new Set((request.secondaryLotIds ?? []).filter((id) => "create" in request.primaryLot || id !== request.primaryLot.existingId)),
  );
  const existingIds = [...("create" in request.primaryLot ? [] : [request.primaryLot.existingId]), ...secondaryLotIds];
  const found = existingIds.length > 0
    ? ((await tx.lot.findMany({
        where: { id: { in: existingIds }, building: { societyId } },
        select: { id: true, buildingId: true, number: true },
      })) ?? [])
    : [];

  let primaryLot: { id: string; buildingId: string; number: string };
  let createdLot = false;
  if ("create" in request.primaryLot) {
    if (!buildingId) throw new LeaseCreationError("Immeuble du nouveau lot non indiqué");
    const l = request.primaryLot.create;
    // A210 : plafond de lots recompté sous verrou consultatif par société (comme l'import en masse, A86).
    if (prepared.maxLots !== null) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`lot-limit:${societyId}`}))`;
    }
    // Changement d'abonnement en cours (relecture R14, point 7), sous le verrou
    // `lot-limit:` quand il est pris : refus immédiat, à réessayer.
    try {
      await assertNoBillingChangeForSociety(tx, societyId);
    } catch (error) {
      if (error instanceof BillingChangeInProgressError) throw new LeaseCreationError(error.message);
      throw error;
    }
    if (prepared.maxLots !== null) {
      const count = await tx.lot.count({ where: { building: { societyId } } });
      if (count >= prepared.maxLots) throw new LeaseCreationError(lotLimitMessage(prepared.maxLots, prepared.planName));
    }
    // A240 : casse et espaces ignorés (« a1 », « A1 » et « A 1 » sont un seul lot).
    const lotNumber = cleanLotNumber(l.number);
    const duplicate = await findLotWithSameNumber(buildingId, lotNumber, { db: tx });
    if (duplicate) throw new LeaseCreationError(`Le lot "${lotNumber}" existe déjà dans cet immeuble`);
    const lot = await tx.lot.create({
      data: {
        buildingId,
        number: lotNumber,
        lotType: l.lotType,
        area: l.area,
        floor: l.floor ?? null,
        position: l.position ?? null,
        description: l.description ?? null,
        dpeClass: l.dpeClass ?? null,
        status: "VACANT",
      },
    });
    primaryLot = { id: lot.id, buildingId, number: lotNumber };
    createdLot = true;
  } else {
    const primaryId = request.primaryLot.existingId;
    const existing = found.find((l) => l.id === primaryId);
    if (!existing || (buildingId && existing.buildingId !== buildingId)) {
      throw new LeaseCreationError(buildingId ? "Lot introuvable dans cet immeuble" : "Un ou plusieurs lots sont introuvables");
    }
    primaryLot = existing;
    buildingId = existing.buildingId;
  }

  // 3. Lots secondaires : autre immeuble que le lot principal seulement par choix explicite (A213).
  const secondaryLots = found.filter((l) => secondaryLotIds.includes(l.id));
  if (secondaryLots.length !== secondaryLotIds.length) {
    throw new LeaseCreationError(
      request.building ? "Un ou plusieurs lots secondaires sont introuvables" : "Un ou plusieurs lots sont introuvables",
    );
  }
  const otherBuilding = secondaryLots.filter((l) => l.buildingId !== primaryLot.buildingId);
  if (otherBuilding.length > 0 && !request.allowMultiBuilding) {
    const numbers = otherBuilding.map((l) => l.number).join(", ");
    throw new LeaseCreationError(
      `Le(s) lot(s) ${numbers} appartiennent à un autre immeuble que le lot principal. ` +
        "Cochez « Associer des lots de plusieurs immeubles » pour les rattacher à ce bail, ou retirez-les.",
    );
  }
  const allLotIds = [primaryLot.id, ...secondaryLotIds];
  const allLots = [primaryLot, ...secondaryLots];

  // 4. Verrou de ligne sur tous les lots puis contrôle d'occupation (A91, A211).
  await lockLotsForUpdate(tx, allLotIds);
  const occupied = await lotsOccupiedByOtherLeases(tx, allLotIds, { from: startDate });
  if (occupied.length > 0) {
    const numbers = allLots.filter((l) => occupied.includes(l.id)).map((l) => l.number).join(", ");
    throw new LeaseCreationError(
      `Le(s) lot(s) ${numbers} ont déjà un bail actif. Résiliez-le avant d'en créer un nouveau.`,
    );
  }

  // 5. Locataire.
  let tenantId: string;
  let createdTenant = false;
  if ("create" in request.tenant) {
    const t = request.tenant.create;
    const specific =
      t.entityType === "PERSONNE_MORALE"
        ? {
            companyName: t.companyName ?? "À compléter",
            companyLegalForm: t.companyLegalForm ?? null,
            siret: t.siret ?? null,
            legalRepName: t.legalRepName ?? null,
            legalRepTitle: t.legalRepTitle ?? null,
            legalRepEmail: t.legalRepEmail ?? null,
            legalRepPhone: t.legalRepPhone ?? null,
          }
        : { firstName: t.firstName ?? "À compléter", lastName: t.lastName ?? "À compléter" };
    const tenant = await tx.tenant.create({
      data: {
        societyId,
        entityType: t.entityType,
        email: t.email,
        phone: t.phone ?? null,
        mobile: t.mobile ?? null,
        ...specific,
      },
    });
    tenantId = tenant.id;
    createdTenant = true;
  } else {
    // Verrou partagé du locataire, après celui des lots (revue R17, M1) : une
    // fusion en cours (locataire FOR NO KEY UPDATE) est attendue, puis la
    // relecture ci-dessous refuse une fiche archivée par la fusion. La fusion
    // ne verrouille jamais de lot : aucun cycle.
    await shareLockTenant(tx, request.tenant.existingId);
    const tenant = await tx.tenant.findFirst({
      where: { id: request.tenant.existingId, societyId, isActive: true, deletedAt: null },
      select: { id: true },
    });
    if (!tenant) throw new LeaseCreationError("Locataire introuvable ou inactif");
    tenantId = tenant.id;
  }

  // 6. Numéro de bail attribué atomiquement (verrou de la ligne société jusqu'au commit),
  //    au plus tard possible pour limiter la durée du verrou.
  const leaseNumber = prepared.assignLeaseNumber ? await allocateLeaseNumber(tx, societyId) : null;

  // 7. Bail, historique du titulaire, LeaseLot (principal + secondaires).
  const indexed = Boolean(terms.indexType) && terms.indexType !== "POURCENTAGE_FIXE";
  const lease = await tx.lease.create({
    data: {
      societyId,
      lotId: primaryLot.id,
      tenantId,
      leaseNumber,
      leaseTemplateId: terms.leaseTemplateId ?? null,
      leaseType: terms.leaseType,
      destination: terms.destination ?? null,
      status: "EN_COURS",
      startDate,
      durationMonths: terms.durationMonths,
      endDate,
      baseRentHT: terms.baseRentHT,
      currentRentHT: terms.baseRentHT,
      depositAmount: terms.depositAmount,
      paymentFrequency: terms.paymentFrequency,
      billingTerm: terms.billingTerm ?? "A_ECHOIR",
      // TVA et honoraires tels que saisis : jamais de valeur par défaut du schéma (A208, A215).
      vatApplicable: terms.vatApplicable,
      vatRate: terms.vatRate,
      indexType: terms.indexType ?? null,
      baseIndexValue: terms.baseIndexValue ?? null,
      baseIndexQuarter: terms.baseIndexQuarter ?? null,
      // Indice initial figé : baseIndexValue évolue à chaque révision.
      initialIndexValue: indexed ? (terms.baseIndexValue ?? null) : null,
      initialIndexQuarter: indexed ? (terms.baseIndexQuarter ?? null) : null,
      indexationRegime: terms.indexationRegime ?? null,
      tenantIsSme: terms.tenantIsSme ?? false,
      comparisonIndexMode: terms.comparisonIndexMode ?? null,
      indexationUpOnly: terms.indexationUpOnly ?? false,
      indexationFloorPct: terms.indexationFloorPct ?? null,
      indexationCapPct: terms.indexationCapPct ?? null,
      revisionFrequency: terms.revisionFrequency ?? 12,
      revisionDateBasis: terms.revisionDateBasis ?? "DATE_SIGNATURE",
      revisionCustomMonth: terms.revisionCustomMonth ?? null,
      revisionCustomDay: terms.revisionCustomDay ?? null,
      fixedAnnualIndexationRate: terms.fixedAnnualIndexationRate ?? null,
      fixedRateMode: terms.fixedRateMode ?? "PAR_REVISION",
      isFurnished: normalizeIsFurnished(terms.leaseType, terms.isFurnished),
      billingAnchorMonth: terms.billingAnchorMonth ?? null,
      billingAnchorDay: terms.billingAnchorDay ?? null,
      rentFreeMonths: terms.rentFreeMonths ?? 0,
      entryFee: terms.entryFee ?? 0,
      tenantWorksClauses: terms.tenantWorksClauses ?? null,
      isThirdPartyManaged: terms.isThirdPartyManaged ?? false,
      managingContactId: terms.managingContactId ?? null,
      managementFeeType: terms.managementFeeType ?? null,
      managementFeeValue: terms.managementFeeValue ?? null,
      managementFeeBasis: terms.managementFeeBasis ?? null,
      managementFeeVatRate: terms.managementFeeVatRate ?? null,
      leaseLots: {
        create: allLotIds.map((lotId, index) => ({ lotId, isPrimary: index === 0 })),
      },
    },
  });

  await tx.leaseTenantHistory.create({
    data: { societyId, leaseId: lease.id, tenantId, startDate },
  });

  // 8. Statut des lots ; loyer pratiqué sur le lot principal.
  await tx.lot.updateMany({ where: { id: { in: allLotIds } }, data: { status: "OCCUPE" } });
  await tx.lot.update({ where: { id: primaryLot.id }, data: { currentRent: terms.baseRentHT } });

  return {
    leaseId: lease.id,
    leaseNumber,
    buildingId: primaryLot.buildingId,
    lotId: primaryLot.id,
    lotIds: allLotIds,
    buildingIds: [...new Set(allLots.map((l) => l.buildingId))],
    tenantId,
    createdLot,
    createdBuilding,
    createdTenant,
    warnings: prepared.legalWarnings,
  };
}

/** Étape 3, après validation de la transaction : journal d'audit (l'échec n'annule rien). */
export async function recordLeaseCreationAudit(
  prepared: PreparedLeaseCreation,
  result: LeaseCreationResult,
): Promise<void> {
  const { request } = prepared;
  await createAuditLog({
    societyId: request.societyId,
    ...(request.actorUserId ? { userId: request.actorUserId } : {}),
    action: "CREATE",
    // L'import PDF garde son entité historique « Import » (suivi des imports).
    entity: request.source === "IMPORT_PDF" ? "Import" : "Lease",
    entityId: result.leaseId,
    details: {
      source: AUDIT_SOURCE[request.source],
      leaseId: result.leaseId,
      ...(result.leaseNumber ? { leaseNumber: result.leaseNumber } : {}),
      buildingId: result.buildingId,
      lotId: result.lotId,
      lotIds: result.lotIds,
      tenantId: result.tenantId,
      baseRentHT: request.terms.baseRentHT,
      vatApplicable: request.terms.vatApplicable,
      vatRate: request.terms.vatRate,
      startDate: prepared.startDate.toISOString(),
      endDate: prepared.endDate.toISOString(),
      createdLot: result.createdLot,
      createdBuilding: result.createdBuilding,
      createdTenant: result.createdTenant,
      ...(request.allowMultiBuilding && result.buildingIds.length > 1 ? { multiBuilding: true } : {}),
      ...(prepared.legalWarnings.length > 0 ? { legalWarnings: prepared.legalWarnings } : {}),
    },
  });
}

/** Les trois étapes dans une transaction unique (bail rapide, bail complet, import PDF). */
export async function createLeaseWithService(
  request: LeaseCreationRequest,
  options: { acceptEndOfPeriodWarning?: boolean } = {},
): Promise<LeaseCreationResult> {
  const prepared = await prepareLeaseCreation(request, { acceptEndOfPeriodWarning: options.acceptEndOfPeriodWarning });
  // Délai allongé (revue R18, M2) : la création attend une fusion de
  // locataires en cours (verrou partagé du locataire), qui peut durer jusqu'à 30 s.
  const result = await prisma.$transaction((tx) => createLeaseInTransaction(tx, prepared), TENANT_LOCK_TX_OPTIONS);
  await recordLeaseCreationAudit(prepared, result);
  // Webhook « lease.created » (API publique A247, offre Enterprise) : émis pour tout bail créé
  // par le service (bail rapide, bail complet, import PDF), jamais bloquant ; le bail n'est relu
  // que si un webhook y est abonné.
  await emitWebhookEvent(request.societyId, "lease.created", async () => {
    const lease = await prisma.lease.findUniqueOrThrow({ where: { id: result.leaseId }, select: leaseSelect });
    return serializeLease(lease);
  });
  return result;
}
