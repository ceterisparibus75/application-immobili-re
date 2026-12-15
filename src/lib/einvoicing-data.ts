/**
 * Données de facturation électronique tirées d'une facture MyGestia
 * (acheteur, facture d'origine d'un avoir, type de bail) et contrôles
 * préalables à la transmission à une plateforme agréée (PA).
 *
 * Sources : tableau DGFiP « données de facture » (art. 41 septies D de
 * l'annexe IV au CGI, août 2026), FAQ DGFiP « Je découvre la facturation
 * électronique » (v. 01/09/2026, § 1 et § 10), spécifications externes v3.2
 * (annexe 7, règles G1.63 et G2.32).
 */

import type { EInvoiceExtras } from "@/lib/einvoice-generator";
import { resolveVatExemption, sirenFrom } from "@/lib/vat-exemption";

export type EInvoiceTenantSource = {
  entityType: string;
  siren?: string | null;
  siret?: string | null;
  autoEntrepreneurSiret?: string | null;
  vatNumber?: string | null;
  email?: string | null;
  billingEmail?: string | null;
};

export type EInvoiceInvoiceSource = {
  invoiceType: string;
  tenant: EInvoiceTenantSource;
  lease?: { leaseType?: string | null } | null;
  creditNoteFor?: { invoiceNumber: string | null; issueDate: Date } | null;
};

/**
 * SIREN du locataire : personne morale (SIREN, sinon SIRET) ou entrepreneur
 * individuel (SIRET d'auto-entrepreneur). Un particulier n'en a pas.
 */
export function tenantSiren(tenant: EInvoiceTenantSource): string | null {
  if (tenant.entityType === "PERSONNE_MORALE") {
    return sirenFrom(tenant.siren) ?? sirenFrom(tenant.siret);
  }
  return sirenFrom(tenant.autoEntrepreneurSiret);
}

/**
 * Locataire particulier (B2C) : personne physique sans SIREN. Sa facture n'est
 * pas acheminée (il n'a pas de plateforme) mais transmise à la PA pour
 * l'e-reporting (art. 290 I-2° du CGI), repérée par la note BAR = B2C.
 */
export function isPrivateIndividual(tenant: EInvoiceTenantSource): boolean {
  return tenant.entityType === "PERSONNE_PHYSIQUE" && !tenantSiren(tenant);
}

/** Données complémentaires du XML Factur-X (à fusionner avec les données du PDF). */
export function buildEInvoiceExtras(invoice: EInvoiceInvoiceSource): EInvoiceExtras {
  const origin = invoice.creditNoteFor;
  return {
    buyer: {
      siren: tenantSiren(invoice.tenant),
      privateIndividual: isPrivateIndividual(invoice.tenant),
      vatNumber: invoice.tenant.vatNumber ?? null,
      email: invoice.tenant.billingEmail || invoice.tenant.email || null,
    },
    precedingInvoice:
      invoice.invoiceType === "AVOIR" && origin?.invoiceNumber
        ? { number: origin.invoiceNumber, issueDate: origin.issueDate.toISOString() }
        : null,
    leaseType: invoice.lease?.leaseType ?? null,
    // Aucune donnée « option TVA sur les débits » en base : TVA exigible à
    // l'encaissement (régime légal des prestations de services).
    vatOnDebits: false,
  };
}

/**
 * Motif pour lequel une facture ne peut pas être transmise à la plateforme agréée,
 * ou null si elle peut l'être.
 */
export function eInvoiceSubmissionBlocker(input: {
  invoiceType: string;
  vatRegime?: string | null;
  leaseType?: string | null;
  buyerSiren: string | null;
  /** Locataire particulier (personne physique sans SIREN) : facture B2C. */
  privateIndividual?: boolean;
  lines: Array<{ vatRate: number }>;
  hasOriginInvoice: boolean;
  hasPeriod: boolean;
}): string | null {
  if (input.invoiceType === "QUITTANCE") {
    return "Une quittance n'est pas une facture : elle ne se transmet pas à la plateforme agréée.";
  }
  if (input.invoiceType === "DEPOT_DE_GARANTIE") {
    return "Le dépôt de garantie est hors du champ de la TVA : il ne se transmet pas à la plateforme agréée.";
  }
  // G1.63 : SIREN de l'acheteur obligatoire pour une facture B2B. Une personne
  // morale sans SIREN est une donnée manquante ; un particulier relève de
  // l'e-reporting (B2C), transmis à la PA sans acheminement.
  if (!input.buyerSiren && !input.privateIndividual) {
    return "Le locataire est une personne morale sans SIREN : renseignez son SIREN ou son SIRET pour transmettre la facture.";
  }
  // FAQ DGFiP § 1 et règle G2.32 : les opérations exonérées par les articles
  // 261 à 261 E du CGI sont hors du champ de la facturation électronique ;
  // art. 290 I du CGI : hors du champ de l'e-reporting également.
  const exemption = resolveVatExemption({
    vatRegime: input.vatRegime,
    invoiceType: input.invoiceType,
    leaseType: input.leaseType,
  });
  const allUntaxed = input.lines.length > 0 && input.lines.every((l) => l.vatRate <= 0);
  if (allUntaxed && exemption.code.startsWith("VATEX-FR-CGI261")) {
    return input.buyerSiren
      ? "Facture entièrement exonérée de TVA (article 261 D du CGI) : hors du champ de la facturation électronique, elle ne se transmet pas à la plateforme agréée."
      : "Facture entièrement exonérée de TVA (article 261 D du CGI) adressée à un particulier : hors du champ de l'e-reporting (article 290 du CGI), elle ne se transmet pas à la plateforme agréée.";
  }
  // BG-3 obligatoire pour un avoir, sauf s'il porte sur une période (BG-14).
  if (input.invoiceType === "AVOIR" && !input.hasOriginInvoice && !input.hasPeriod) {
    return "L'avoir doit référencer la facture qu'il annule (numéro et date) ou une période de facturation.";
  }
  return null;
}
