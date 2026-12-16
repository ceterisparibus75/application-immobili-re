// Helpers de mapping entre la réponse IA et le formulaire de revue.

import type { ReviewForm, TenantOption } from "./import-types";
import type { ImportInput } from "@/actions/import-shared";
import { numberOr, numberOrNull } from "@/lib/number-input";
import { LEASE_TYPES, getDefaultVat, type LeaseType } from "@/validations/lease";
import { resolveLeaseVatApplicable, resolveLeaseVatRate, resolveManagementFeeVatRate } from "@/lib/lease-vat-input";

/** Type de bail reconnu, sinon bail commercial (valeur par défaut du formulaire). */
function asLeaseType(value: unknown): LeaseType {
  return (LEASE_TYPES as readonly string[]).includes(String(value)) ? (String(value) as LeaseType) : "COMMERCIAL_369";
}

export function tenantLabel(t: TenantOption) {
  return t.entityType === "PERSONNE_MORALE"
    ? (t.companyName ?? t.email)
    : `${t.firstName ?? ""} ${t.lastName ?? ""}`.trim() || t.email;
}

export function emptyReview(): ReviewForm {
  return {
    immeuble: { name: "", addressLine1: "", city: "", postalCode: "", buildingType: "COMMERCE" },
    lot: { number: "", lotType: "LOCAL_COMMERCIAL", area: "", floor: "", position: "" },
    locataire: {
      entityType: "PERSONNE_MORALE",
      companyName: "", companyLegalForm: "", siret: "",
      legalRepName: "", legalRepTitle: "", legalRepEmail: "", legalRepPhone: "",
      firstName: "", lastName: "",
      email: "", phone: "", mobile: "",
    },
    bail: {
      leaseType: "COMMERCIAL_369", destination: "", startDate: "", durationMonths: "108",
      baseRentHT: "", depositAmount: "0",
      paymentFrequency: "MENSUEL", billingTerm: "A_ECHOIR", vatApplicable: true, vatRate: "20",
      indexType: "", baseIndexValue: "", baseIndexQuarter: "",
      fixedAnnualIndexationRate: "", billingAnchorMonth: "", billingAnchorDay: "",
      revisionFrequency: "12",
      revisionDateBasis: "DATE_SIGNATURE", revisionCustomMonth: "", revisionCustomDay: "",
      rentFreeMonths: "0", entryFee: "0", tenantWorksClauses: "",
      isThirdPartyManaged: false, managingContactId: "",
      managementFeeType: "POURCENTAGE", managementFeeValue: "0",
      managementFeeBasis: "LOYER_HT", managementFeeVatRate: "20",
    },
  };
}

export function aiToForm(ai: Record<string, unknown>): ReviewForm {
  const base = emptyReview();
  const imm = (ai.immeuble ?? {}) as Record<string, unknown>;
  const lot = (ai.lot ?? {}) as Record<string, unknown>;
  const loc = (ai.locataire ?? {}) as Record<string, unknown>;
  const bail = (ai.bail ?? {}) as Record<string, unknown>;

  return {
    immeuble: {
      name: String(imm.name ?? ""),
      addressLine1: String(imm.addressLine1 ?? ""),
      city: String(imm.city ?? ""),
      postalCode: String(imm.postalCode ?? ""),
      buildingType: String(imm.buildingType ?? "COMMERCE"),
    },
    lot: {
      number: String(lot.number ?? ""),
      lotType: String(lot.lotType ?? "LOCAL_COMMERCIAL"),
      area: lot.area != null ? String(lot.area) : "",
      floor: String(lot.floor ?? ""),
      position: String(lot.position ?? ""),
    },
    locataire: {
      entityType: (loc.entityType === "PERSONNE_PHYSIQUE" ? "PERSONNE_PHYSIQUE" : "PERSONNE_MORALE") as "PERSONNE_MORALE" | "PERSONNE_PHYSIQUE",
      companyName: String(loc.companyName ?? ""),
      companyLegalForm: String(loc.companyLegalForm ?? ""),
      siret: String(loc.siret ?? ""),
      legalRepName: String(loc.legalRepName ?? ""),
      legalRepTitle: String(loc.legalRepTitle ?? ""),
      legalRepEmail: String(loc.legalRepEmail ?? ""),
      legalRepPhone: String(loc.legalRepPhone ?? ""),
      firstName: String(loc.firstName ?? ""),
      lastName: String(loc.lastName ?? ""),
      email: String(loc.email ?? base.locataire.email),
      phone: String(loc.phone ?? ""),
      mobile: String(loc.mobile ?? ""),
    },
    bail: {
      leaseType: String(bail.leaseType ?? "COMMERCIAL_369"),
      destination: bail.destination != null && bail.destination !== "null" ? String(bail.destination) : "",
      startDate: String(bail.startDate ?? ""),
      durationMonths: bail.durationMonths != null ? String(bail.durationMonths) : "108",
      baseRentHT: bail.baseRentHT != null ? String(bail.baseRentHT) : "",
      depositAmount: bail.depositAmount != null ? String(bail.depositAmount) : "0",
      paymentFrequency: String(bail.paymentFrequency ?? "MENSUEL"),
      billingTerm: String(bail.billingTerm ?? "A_ECHOIR"),
      // A208 : valeur lue conservée (0 compris) ; absente → défaut du type de bail
      // (aucune TVA sur un bail d'habitation).
      vatApplicable: resolveLeaseVatApplicable(
        typeof bail.vatApplicable === "boolean" ? bail.vatApplicable : null,
        asLeaseType(bail.leaseType),
      ),
      vatRate: bail.vatRate != null && bail.vatRate !== "" ? String(bail.vatRate) : String(getDefaultVat(asLeaseType(bail.leaseType)).rate),
      indexType: bail.indexType != null && bail.indexType !== "null" ? String(bail.indexType) : "",
      baseIndexValue: bail.baseIndexValue != null ? String(bail.baseIndexValue) : "",
      baseIndexQuarter: bail.baseIndexQuarter != null ? String(bail.baseIndexQuarter) : "",
      fixedAnnualIndexationRate: bail.fixedAnnualIndexationRate != null ? String(bail.fixedAnnualIndexationRate) : "",
      billingAnchorMonth: bail.billingAnchorMonth != null ? String(bail.billingAnchorMonth) : "",
      billingAnchorDay: bail.billingAnchorDay != null ? String(bail.billingAnchorDay) : "",
      revisionFrequency: bail.revisionFrequency != null ? String(bail.revisionFrequency) : "12",
      revisionDateBasis: bail.revisionDateBasis != null && bail.revisionDateBasis !== "null" ? String(bail.revisionDateBasis) : "DATE_SIGNATURE",
      revisionCustomMonth: bail.revisionCustomMonth != null ? String(bail.revisionCustomMonth) : "",
      revisionCustomDay: bail.revisionCustomDay != null ? String(bail.revisionCustomDay) : "",
      rentFreeMonths: bail.rentFreeMonths != null ? String(bail.rentFreeMonths) : "0",
      entryFee: bail.entryFee != null ? String(bail.entryFee) : "0",
      tenantWorksClauses: String(bail.tenantWorksClauses ?? ""),
      isThirdPartyManaged: bail.isThirdPartyManaged === true,
      managingContactId: "",
      managementFeeType: String(bail.managementFeeType ?? "POURCENTAGE"),
      managementFeeValue: bail.managementFeeValue != null ? String(bail.managementFeeValue) : "0",
      managementFeeBasis: String(bail.managementFeeBasis ?? "LOYER_HT"),
      managementFeeVatRate: bail.managementFeeVatRate != null ? String(bail.managementFeeVatRate) : "20",
    },
  };
}

// ─── Sub-components ───────────────────────────────────────────────────────────

/** Éléments existants choisis à l'écran de vérification (sinon créés). */
export type ImportSelection = {
  existingBuildingId?: string;
  existingLotId?: string;
  existingTenantId?: string;
};

/** Données envoyées à `importFromPdf` depuis le formulaire de vérification. */
export function buildImportInput(form: ReviewForm, selection: ImportSelection): ImportInput {
  return {
    building: {
      existingId: selection.existingBuildingId,
      name: form.immeuble.name,
      addressLine1: form.immeuble.addressLine1,
      city: form.immeuble.city,
      postalCode: form.immeuble.postalCode,
      buildingType: form.immeuble.buildingType as ImportInput["building"]["buildingType"],
    },
    lot: {
      existingId: selection.existingLotId,
      number: form.lot.number,
      lotType: form.lot.lotType as ImportInput["lot"]["lotType"],
      area: numberOr(form.lot.area, Number.NaN),
      floor: form.lot.floor || null,
      position: form.lot.position || null,
    },
    tenant: {
      existingId: selection.existingTenantId,
      entityType: form.locataire.entityType,
      companyName: form.locataire.companyName || null,
      companyLegalForm: form.locataire.companyLegalForm || null,
      siret: form.locataire.siret || null,
      legalRepName: form.locataire.legalRepName || null,
      legalRepTitle: form.locataire.legalRepTitle || null,
      legalRepEmail: form.locataire.legalRepEmail || null,
      legalRepPhone: form.locataire.legalRepPhone || null,
      firstName: form.locataire.firstName || null,
      lastName: form.locataire.lastName || null,
      email: form.locataire.email,
      phone: form.locataire.phone || null,
      mobile: form.locataire.mobile || null,
    },
    lease: {
      leaseType: form.bail.leaseType as ImportInput["lease"]["leaseType"],
      destination: (form.bail.destination || null) as ImportInput["lease"]["destination"],
      startDate: form.bail.startDate,
      durationMonths: numberOr(form.bail.durationMonths, 108) || 108,
      baseRentHT: numberOr(form.bail.baseRentHT, Number.NaN),
      depositAmount: numberOr(form.bail.depositAmount, 0),
      paymentFrequency: form.bail.paymentFrequency as ImportInput["lease"]["paymentFrequency"],
      billingTerm: form.bail.billingTerm as ImportInput["lease"]["billingTerm"],
      vatApplicable: form.bail.vatApplicable,
      // A208 : 0 % saisi reste 0 % ; champ vide → défaut du type de bail.
      vatRate: resolveLeaseVatRate(form.bail.vatRate, asLeaseType(form.bail.leaseType)),
      indexType: (form.bail.indexType || null) as ImportInput["lease"]["indexType"],
      baseIndexValue: numberOrNull(form.bail.baseIndexValue),
      baseIndexQuarter: form.bail.baseIndexQuarter || null,
      fixedAnnualIndexationRate: numberOrNull(form.bail.fixedAnnualIndexationRate),
      billingAnchorMonth: numberOrNull(form.bail.billingAnchorMonth),
      billingAnchorDay: numberOrNull(form.bail.billingAnchorDay),
      revisionFrequency: numberOr(form.bail.revisionFrequency, 12) || 12,
      revisionDateBasis: (form.bail.revisionDateBasis || "DATE_SIGNATURE") as ImportInput["lease"]["revisionDateBasis"],
      revisionCustomMonth: numberOrNull(form.bail.revisionCustomMonth),
      revisionCustomDay: numberOrNull(form.bail.revisionCustomDay),
      rentFreeMonths: numberOr(form.bail.rentFreeMonths, 0),
      entryFee: numberOr(form.bail.entryFee, 0),
      tenantWorksClauses: form.bail.tenantWorksClauses || null,
      isThirdPartyManaged: form.bail.isThirdPartyManaged,
      managingContactId: form.bail.managingContactId || null,
      managementFeeType: form.bail.isThirdPartyManaged ? (form.bail.managementFeeType || null) as ImportInput["lease"]["managementFeeType"] : null,
      managementFeeValue: form.bail.isThirdPartyManaged ? (numberOrNull(form.bail.managementFeeValue) || null) : null,
      managementFeeBasis: form.bail.isThirdPartyManaged ? (form.bail.managementFeeBasis || null) as ImportInput["lease"]["managementFeeBasis"] : null,
      managementFeeVatRate: form.bail.isThirdPartyManaged ? resolveManagementFeeVatRate(form.bail.managementFeeVatRate) : null,
    },
  };
}
