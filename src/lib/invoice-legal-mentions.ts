/**
 * Mentions obligatoires de la réforme de la facturation électronique imprimées
 * sur le PDF lisible des factures et avoirs (jamais sur une quittance).
 *
 * Source : article 242 nonies A de l'annexe II au CGI, dans sa rédaction issue
 * du décret n° 2022-1033 du 20 juillet 2022, applicable aux factures émises à
 * compter du 1er septembre 2026 (1er septembre 2027 pour les PME et
 * micro-entreprises qui ne sont pas membres d'un assujetti unique) :
 * - numéro SIREN du client ;
 * - catégorie de l'opération (livraisons de biens, prestations de services ou les deux) ;
 * - mention « Option pour le paiement de la taxe d'après les débits » si l'option est exercée ;
 * - en cas d'exonération, la disposition du CGI qui la fonde ;
 * - pour une facture rectificative (avoir), la référence de la facture initiale.
 *
 * Le motif d'exonération vient de `resolveVatExemption` (src/lib/vat-exemption.ts),
 * la même fonction que le BT-120 du XML Factur-X : le PDF et le XML ne peuvent
 * pas diverger.
 */

import { resolveVatExemption } from "@/lib/vat-exemption";

export const CATEGORIE_OPERATION_SERVICES = "Prestations de services";
export const MENTION_TVA_DEBITS = "Option pour le paiement de la taxe d'après les débits";

export type InvoiceLegalMentionsInput = {
  invoiceType: string;
  isAvoir: boolean;
  leaseType?: string | null;
  society?: { vatRegime?: string | null } | null;
  tenant: { siren?: string | null };
  lines: Array<{ vatRate: number }>;
  creditNoteForNumber?: string | null;
  /** Date d'émission (ISO) de la facture d'origine d'un avoir. */
  creditNoteForDate?: string | null;
  /** Option pour la TVA sur les débits — aucune donnée en base à ce jour. */
  vatOnDebits?: boolean | null;
};

export type InvoiceLegalMentions = {
  /** SIREN du client, s'il est connu. */
  buyerSiren: string | null;
  /** Catégorie de l'opération, ou null pour un document qui n'en porte pas. */
  operationCategory: string | null;
  /** « Option pour le paiement de la taxe d'après les débits », si l'option est active. */
  vatOnDebits: string | null;
  /** Motif d'exonération (ou d'absence de TVA) des lignes à 0 %. */
  exemption: string | null;
  /** Référence de la facture d'origine d'un avoir. */
  originInvoice: string | null;
};

const EMPTY: InvoiceLegalMentions = {
  buyerSiren: null,
  operationCategory: null,
  vatOnDebits: null,
  exemption: null,
  originInvoice: null,
};

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString("fr-FR", { timeZone: "Europe/Paris" });
}

export function buildInvoiceLegalMentions(data: InvoiceLegalMentionsInput): InvoiceLegalMentions {
  // Une quittance n'est pas une facture : aucune de ces mentions.
  if (data.invoiceType === "QUITTANCE") return EMPTY;

  const isAvoir = data.isAvoir || data.invoiceType === "AVOIR";
  // Le dépôt de garantie n'est la contrepartie d'aucune opération : pas de catégorie.
  const isDeposit = data.invoiceType === "DEPOT_DE_GARANTIE";
  const vatRegime = data.society?.vatRegime ?? null;

  const untaxed = data.lines.filter((l) => l.vatRate <= 0).length;
  const taxed = data.lines.length - untaxed;

  // Franchise en base : la mention « TVA non applicable, art. 293 B du CGI » est
  // déjà imprimée par le PDF pour toute la facture ; pas de doublon ici.
  let exemption: string | null = null;
  if (untaxed > 0 && vatRegime !== "FRANCHISE") {
    const text = resolveVatExemption({
      vatRegime,
      invoiceType: data.invoiceType,
      leaseType: data.leaseType ?? null,
    }).text;
    exemption = taxed > 0 ? `Lignes à 0 % : ${text}` : text;
  }

  let originInvoice: string | null = null;
  if (isAvoir && data.creditNoteForNumber) {
    originInvoice = data.creditNoteForDate
      ? `Avoir se rapportant à la facture n° ${data.creditNoteForNumber} du ${formatDate(data.creditNoteForDate)}`
      : `Avoir se rapportant à la facture n° ${data.creditNoteForNumber}`;
  }

  const buyerSiren = data.tenant.siren?.replace(/\s+/g, "") || null;

  return {
    buyerSiren,
    operationCategory: isDeposit ? null : CATEGORIE_OPERATION_SERVICES,
    vatOnDebits: data.vatOnDebits && taxed > 0 ? MENTION_TVA_DEBITS : null,
    exemption,
    originInvoice,
  };
}
