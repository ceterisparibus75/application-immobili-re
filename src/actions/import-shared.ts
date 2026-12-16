// Types partagés pour les imports — pas de "use server".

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

export type ImportBuildingInput = {
  existingId?: string;
  name: string;
  addressLine1: string;
  city: string;
  postalCode: string;
  buildingType: BuildingType;
};

export type ImportLotInput = {
  existingId?: string;
  number: string;
  lotType: LotType;
  area: number;
  floor?: string | null;
  position?: string | null;
  /** Classe DPE A–G (gel des loyers F/G) */
  dpeClass?: string | null;
};

export type ImportTenantInput = {
  existingId?: string;
  entityType: TenantEntityType;
  // Personne morale
  companyName?: string | null;
  companyLegalForm?: string | null;
  siret?: string | null;
  legalRepName?: string | null;
  legalRepTitle?: string | null;
  legalRepEmail?: string | null;
  legalRepPhone?: string | null;
  // Personne physique
  firstName?: string | null;
  lastName?: string | null;
  // Commun
  email: string;
  phone?: string | null;
  mobile?: string | null;
};

export type ImportLeaseInput = {
  leaseType: LeaseType;
  destination?: LeaseDestination | null;
  startDate: string;
  durationMonths: number;
  baseRentHT: number;
  depositAmount: number;
  paymentFrequency: PaymentFrequency;
  billingTerm?: "A_ECHOIR" | "ECHU";
  vatApplicable: boolean;
  vatRate: number;
  indexType?: IndexType | null;
  baseIndexValue?: number | null;
  baseIndexQuarter?: string | null;
  fixedAnnualIndexationRate?: number | null;
  fixedRateMode?: "PAR_REVISION" | "PAR_AN";
  /** Colocation, sous-location : logement meublé ; absent = inconnu (décision du 16/12/2026). */
  isFurnished?: boolean | null;
  /** Régime d'indexation explicite (null = déduit du type de bail) */
  indexationRegime?: IndexationRegime | null;
  tenantIsSme?: boolean;
  comparisonIndexMode?: "PUBLIE_A_ECHEANCE" | "MEME_TRIMESTRE_A_PARUTION" | null;
  /** Clauses particulières : hausse uniquement, plancher et plafond de variation par révision (%) */
  indexationUpOnly?: boolean;
  indexationFloorPct?: number | null;
  indexationCapPct?: number | null;
  billingAnchorMonth?: number | null;
  billingAnchorDay?: number | null;
  revisionFrequency?: number;
  revisionDateBasis?: RevisionDateBasis | null;
  revisionCustomMonth?: number | null;
  revisionCustomDay?: number | null;
  rentFreeMonths: number;
  entryFee: number;
  tenantWorksClauses?: string | null;
  isThirdPartyManaged?: boolean;
  managingContactId?: string | null;
  managementFeeType?: ManagementFeeType | null;
  managementFeeValue?: number | null;
  managementFeeBasis?: ManagementFeeBasis | null;
  managementFeeVatRate?: number | null;
};

export type ImportInput = {
  building: ImportBuildingInput;
  lot: ImportLotInput;
  tenant: ImportTenantInput;
  lease: ImportLeaseInput;
  secondaryLotIds?: string[];
  /** Lots secondaires d'un autre immeuble que le lot principal : choix explicite (A213). */
  allowMultiBuilding?: boolean;
};

export type ImportResult = {
  leaseId: string;
  buildingId: string;
  lotId: string;
  tenantId: string;
  /** Avertissements légaux (B10) : bail créé, points à vérifier. */
  warnings?: string[];
};
