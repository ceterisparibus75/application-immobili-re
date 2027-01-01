/**
 * Générateur Factur-X (ZUGFeRD / CII) — Profil EN16931
 *
 * Prépare un PDF avec XML CII embarqué pour validation EN 16931 et
 * contrôle des données de la réforme française de la facturation
 * électronique (art. 289 bis du CGI, art. 41 septies D de l'annexe IV au CGI).
 *
 * Données réglementaires portées (tableau DGFiP « données de facture », août 2026,
 * et annexe 1 « format sémantique Flux 1 » des spécifications externes v3.2) :
 * - BT-30 / BT-47 : SIREN du vendeur et de l'acheteur, schéma 0002 ;
 * - BT-31 / BT-48 : numéros de TVA intracommunautaire ;
 * - BT-34 / BT-49 : adresses électroniques (schéma 0225 = SIREN dans l'annuaire) ;
 * - BT-23 : cadre de facturation (S1 = facture de prestation de services) ;
 * - BT-8 : option pour le paiement de la TVA d'après les débits (code 5) ;
 * - BT-120 / BT-121 : motif d'exonération de TVA (règle G1.41 / BR-E-10) ;
 * - BG-3 (BT-25 / BT-26) : facture d'origine d'un avoir ;
 * - BG-14 : période de facturation (période de loyer).
 *
 * Utilise node-zugferd (https://github.com/jslno/node-zugferd).
 */

import { z } from "zod";
import { invoiceAdvance } from "./invoice-advance";
import { roundCents as round, hasSubCentFraction } from "./invoice-rounding";
import { MAX_BATCH_ITEMS } from "@/lib/collection-limit";
import { zugferd } from "node-zugferd";
import { EN16931 } from "node-zugferd/profile/en16931";
import { createProfile } from "node-zugferd/profile";
import type { InvoicePdfData } from "@/lib/invoice-pdf";
import { resolveVatExemption, sirenFrom, type VatExemption } from "@/lib/vat-exemption";
import { normalizeFacturXmp } from "./facturx-xmp";
import { paymentNotes } from "@/lib/late-payment-mentions";

// Règles partagées avec le PDF lisible (src/lib/vat-exemption.ts) : réexportées ici.
export { resolveVatExemption, sirenFrom, type VatExemption };

// ---------------------------------------------------------------------------
// Profil EN16931 corrigé
// ---------------------------------------------------------------------------

/**
 * node-zugferd 0.1.1-beta.1 ne déclare pas les clés BT-47-00 / BT-47 sur le bloc
 * « organisation » de l'acheteur : le masque du profil l'écarte et le SIREN de
 * l'acheteur (BT-47, obligatoire depuis le 1er septembre 2026) disparaît du XML.
 * On complète le schéma du profil (fusion `defu` : seules les clés absentes sont
 * ajoutées) pour que le bloc SpecifiedLegalOrganization de l'acheteur soit émis.
 */
const agreement = EN16931.schema.transaction.shape.tradeAgreement;
const buyer = agreement.shape.buyer;
const organization = buyer.shape.organization;
const EN16931_FR = createProfile({
  ...EN16931,
  schema: {
    ...EN16931.schema,
    transaction: {
      ...EN16931.schema.transaction,
      shape: {
        ...EN16931.schema.transaction.shape,
        tradeAgreement: {
          ...agreement,
          shape: {
            ...agreement.shape,
            buyer: {
              ...buyer,
              shape: {
                ...buyer.shape,
                organization: {
                  ...organization,
                  key: "BT-47-00",
                  shape: { ...organization.shape, registrationIdentifier: { type: "object", key: "BT-47" } },
                },
              },
            },
          },
        },
      },
    },
  },
});

// Instance partagée (profil EN16931 — lignes de détail + ventilation TVA).
// Validation XSD désactivée ici (dépendance Java facultative) : les tests valident
// le XML produit contre le XSD Factur-X 1.07.3 EN16931 fourni par node-zugferd.
const invoicer = zugferd({ profile: EN16931_FR as typeof EN16931, strict: false, logger: { disabled: true } });

/**
 * Type inféré depuis le profil EN16931.
 */
type InvoiceSchema = typeof invoicer.$Infer.Schema;
type VatCategory = "S" | "E" | "O";

// ---------------------------------------------------------------------------
// Données d'entrée
// ---------------------------------------------------------------------------

/**
 * Données propres à la facture électronique, en complément des données du PDF.
 * À compléter selon le destinataire et la nature de la pièce.
 */
export type EInvoiceExtras = {
  /** Acheteur (locataire) — identifiants pour BT-47, BT-48, BT-49. */
  buyer?: {
    siren?: string | null;
    /** Particulier sans SIREN : facture B2C (note BAR = B2C, e-reporting sans acheminement). */
    privateIndividual?: boolean;
    vatNumber?: string | null;
    email?: string | null;
  } | null;
  /** Facture d'origine d'un avoir (BG-3 : BT-25 numéro, BT-26 date d'émission). */
  precedingInvoice?: { number: string; issueDate: string } | null;
  /** Type de bail — détermine le motif d'exonération (article 261 D du CGI). */
  leaseType?: string | null;
  /**
   * Option pour le paiement de la TVA d'après les débits (BT-8 = 5).
   * Aucune donnée en base à ce jour : par défaut TVA exigible à l'encaissement
   * (régime légal des prestations de services).
   */
  vatOnDebits?: boolean | null;
};

export type EInvoiceData = InvoicePdfData & EInvoiceExtras;

/**
 * Convertit les données de la facture MyGestia en structure Factur-X EN16931
 * puis embed le XML CII dans le buffer PDF fourni.
 *
 * @param pdfBuffer - Buffer du PDF généré par @react-pdf/renderer
 * @param data      - Données de la facture
 * @returns Buffer PDF/A-3b avec XML Factur-X embarqué
 */
export async function generateFacturX(
  pdfBuffer: Buffer,
  data: EInvoiceData
): Promise<Buffer> {
  const schema = buildSchema(data);
  const invoice = invoicer.create(schema);

  const label = data.isAvoir ? "Avoir" : "Facture";
  const pdfA = await invoice.embedInPdf(pdfBuffer, {
    metadata: {
      title: `${label} ${data.invoiceNumber}`,
      author: data.society?.name ?? "MyGestia",
      subject: `${label} électronique ${data.invoiceNumber}`,
      keywords: ["facture", "factur-x", "mygestia"],
    },
  });

  return normalizeFacturXmp(pdfA, true);
}

/**
 * Génère uniquement le XML CII sans PDF (soumission à la plateforme agréée).
 */
export async function generateFacturXml(data: EInvoiceData): Promise<string> {
  const schema = buildSchema(data);
  const invoice = invoicer.create(schema);
  return invoice.toXML();
}

// ---------------------------------------------------------------------------
// Règles réglementaires (exportées pour les tests et la soumission PA)
// ---------------------------------------------------------------------------

/** Cadre de facturation (BT-23) d'une facture de prestation de services. */
export const CADRE_FACTURATION_SERVICES = "S1";


/** Code pays ISO 3166-1 alpha-2 (la société stocke souvent « France »). */
export function normalizeCountryCode(country: string | null | undefined): string {
  const value = (country ?? "").trim();
  if (/^[A-Za-z]{2}$/.test(value)) return value.toUpperCase();
  const known: Record<string, string> = {
    france: "FR",
    belgique: "BE",
    luxembourg: "LU",
    suisse: "CH",
    monaco: "MC",
    allemagne: "DE",
    espagne: "ES",
    italie: "IT",
  };
  return known[value.toLowerCase()] ?? "FR";
}

/** Catégorie de TVA d'une ligne (S si taxée, sinon motif d'exonération / hors champ). */
export function lineVatCategory(vatRate: number, exemption: VatExemption): VatCategory {
  return vatRate > 0 ? "S" : exemption.category;
}

// ---------------------------------------------------------------------------
// Construction du schéma EN16931 selon les types node-zugferd
// ---------------------------------------------------------------------------

type SchemaLine = InvoiceSchema["transaction"]["line"][number];
type SchemaVat = NonNullable<InvoiceSchema["transaction"]["tradeSettlement"]["vatBreakdown"]>[number];
type CountryCode = InvoiceSchema["transaction"]["tradeAgreement"]["seller"]["postalAddress"]["countryCode"];

/** Seuls les messages fixes de cette classe peuvent être présentés à l’écran. */
export class InvoiceDataError extends Error {}

export function buildSchema(data: EInvoiceData): InvoiceSchema {
  if (data.lines.length > MAX_BATCH_ITEMS) throw new InvoiceDataError("Trop de lignes pour la génération Factur-X");
  const place = data.verifiedServiceLocation;
  if (place && (place.countryCode !== "FR" || !/^\d{5}$/.test(place.postCode) ||
    ![place.line1,place.city].every(v => typeof v === "string" && v.trim() === v && v.length > 0 && v.length <= 70 && !/[\r\n]/.test(v))))
    throw new InvoiceDataError("Factur-X : lieu de prestation à vérifier.");
  const soc = data.society;
  if (!soc?.name?.trim() || !data.tenant.name?.trim() || /^[-—]+$/.test(data.tenant.name.trim()) || !data.invoiceNumber.trim() || !data.lines.length)
    throw new InvoiceDataError("Factur-X : vendeur, acheteur, numéro et lignes obligatoires.");
  if (data.isAvoir !== (data.invoiceType === "AVOIR"))
    throw new InvoiceDataError("Factur-X : nature de l’avoir incohérente.");
  if (data.isAvoir && !data.precedingInvoice?.number.trim() && !(data.periodStart && data.periodEnd))
    throw new InvoiceDataError("Factur-X : facture d’origine ou période de l’avoir manquante.");
  if (!data.issueDate || !data.dueDate || (data.precedingInvoice && (!data.precedingInvoice.number.trim() || !data.precedingInvoice.issueDate))
    || [data.issueDate, data.dueDate, data.periodStart, data.periodEnd, data.precedingInvoice?.issueDate]
      .some(d => d != null && !validInvoiceDate(d))
    || (data.precedingInvoice && data.precedingInvoice.issueDate.slice(0, 10) > data.issueDate.slice(0, 10))
    || (data.periodStart && data.periodEnd && Date.parse(data.periodStart) > Date.parse(data.periodEnd)))
    throw new InvoiceDataError("Factur-X : dates à vérifier.");

  // 380 = facture commerciale, 381 = avoir. Un avoir porte des montants positifs :
  // c'est le code 381 qui en donne le sens (les lignes d'avoir sont négatives en base).
  const typeCode: InvoiceSchema["typeCode"] = data.isAvoir ? "381" : "380";
  const sign = data.isAvoir && data.totalTTC < 0 ? -1 : 1;

  const exemption = resolveVatExemption({
    vatRegime: soc?.vatRegime,
    invoiceType: data.invoiceType,
    leaseType: data.leaseType,
  });

  const lines = data.lines.map((l) => {
    const quantity = l.quantity ?? 1;
    // Anciennes lignes forfaitaires sans détail unitaire. Ne jamais inventer
    // un prix moyen quand une quantité multiple a été renseignée.
    const unitPrice = l.unitPrice ?? (quantity === 1 ? l.totalHT : NaN);
    if (!l.label.trim() || !Number.isFinite(quantity) || !quantity || !Number.isFinite(unitPrice)
      || !Number.isFinite(l.vatRate) || l.vatRate < 0 || !isMoney(l.totalHT) || !isMoney(l.totalTTC)
      || Number(quantity.toFixed(6)) !== quantity || Number(unitPrice.toFixed(6)) !== unitPrice
      || Number(l.vatRate.toFixed(2)) !== l.vatRate
      || round(quantity * unitPrice) !== round(l.totalHT)
      || round(l.totalHT * l.vatRate / 100) !== round(l.totalTTC - l.totalHT))
      throw new InvoiceDataError("Factur-X : vérifier désignation, quantité, prix et TVA de chaque ligne.");
    return {
      label: l.label,
      // BT-146 est positif ou nul. Le sens d’une remise est porté par BT-129.
      unitPrice: Math.abs(unitPrice),
      quantity: quantity * (unitPrice < 0 ? -1 : 1) * sign,
      totalHT: round(l.totalHT * sign),
      vatAmount: round((l.totalTTC - l.totalHT) * sign),
      vatRate: l.vatRate,
      category: lineVatCategory(l.vatRate, exemption),
    };
  });
  const hasOutOfScope = lines.some((l) => l.category === "O");

  const vatBreakdown = computeVatBreakdown(lines);
  const lineTotal = round(lines.reduce((sum, l) => sum + l.totalHT, 0));
  const taxTotal = round(vatBreakdown.reduce((sum, v) => sum + v.vatAmount, 0));
  const grandTotal = round(lineTotal + taxTotal);

  if (![data.totalHT, data.totalVAT, data.totalTTC].every(isMoney) ||
    round(data.totalHT * sign) !== lineTotal || round(data.totalVAT * sign) !== taxTotal ||
    round(data.totalTTC * sign) !== grandTotal)
    throw new InvoiceDataError("Factur-X : les totaux de la facture diffèrent du détail.");
  if (hasOutOfScope && vatBreakdown.length !== 1)
    throw new InvoiceDataError("Factur-X : la TVA hors champ ne peut pas être mélangée aux autres catégories.");
  if (vatBreakdown.some(v => round(v.basisHT * v.vatRate / 100) !== v.vatAmount))
    throw new InvoiceDataError("Factur-X : écart d’arrondi entre TVA par ligne et TVA par taux à vérifier.");
  // BT-113 porte uniquement les versements antérieurs ou simultanés à l’émission.
  // Les règlements ultérieurs du compte locataire ne réécrivent pas la pièce.
  const paid = invoiceAdvance(data);
  if (data.payments.some(p => !validInvoiceDate(p.paidAt) || !isMoney(p.amount))
    || !isMoney(paid) || paid < 0 || paid > grandTotal || (data.isAvoir && paid !== 0))
    throw new InvoiceDataError("Factur-X : montants déjà réglés à vérifier.");

  const sellerSiren = sirenFrom(soc?.siret);
  const buyerSiren = data.buyer?.privateIndividual ? null : sirenFrom(data.buyer?.siren);
  const sellerVat = hasOutOfScope ? null : cleanVatNumber(soc?.vatNumber);
  // Même garde pour le PDF et l’envoi CII, y compris hors des routes HTTP.
  if (data.buyer?.privateIndividual === false && !buyerSiren) {
    throw new InvoiceDataError("Identifiant professionnel de l’acheteur manquant ou invalide.");
  }
  if (data.buyer?.privateIndividual && (data.buyer.siren?.trim() || data.buyer.vatNumber?.trim() ||
      data.tenant.siren?.trim() || data.reviewedPayment === "professional")) {
    throw new InvoiceDataError("Identité ou clause incompatible avec le circuit particulier.");
  }
  // Sans BT-49 vérifié, conserver le dossier en attente plutôt que d’émettre
  // un document auquel la plateforme appliquerait les contrôles professionnels.
  const buyerEmail = data.buyer?.email?.trim();
  if (data.buyer?.privateIndividual && !z.string().email().safeParse(buyerEmail).success) {
    throw new InvoiceDataError("Vérifiez l’adresse électronique de facturation du particulier avant émission.");
  }
  const buyerVat = hasOutOfScope ? null : cleanVatNumber(data.buyer?.vatNumber);
  if (!hasOutOfScope && !sellerVat)
    throw new InvoiceDataError("Factur-X : identifiant fiscal ou numéro de TVA du vendeur requis.");
  const buyerAddress = splitFrenchAddress(data.tenant.address);

  const notes: Array<{ content: string; subjectCode: string }> = [];
  if (buyerSiren) {
    notes.push({ subjectCode: "BAR", content: "B2B" });
    notes.push(...paymentNotes(data));
  } else if (data.buyer?.privateIndividual) {
    // Documentation SUPER PDP « E-reporting » : facture B2C repérée par BAR = B2C.
    notes.push({ subjectCode: "BAR", content: "B2C" });
  }
  if (data.note?.trim()) notes.push({ subjectCode: "AAI", content: data.note.trim().slice(0, 1024) });

  return {
    // BT-23 — cadre de facturation : la location est une prestation de services
    businessProcessType: CADRE_FACTURATION_SERVICES,
    number: data.invoiceNumber,
    typeCode,
    issueDate: new Date(data.issueDate),
    ...(notes.length > 0 ? { includedNote: notes } : {}),

    transaction: {
      // Accord commercial (vendeur / acheteur)
      tradeAgreement: {
        seller: {
          name: soc.name,
          // BT-30 : SIREN du vendeur, schéma 0002 (G1.63)
          ...(sellerSiren
            ? { organization: { registrationIdentifier: { value: sellerSiren, schemeIdentifier: "0002" } } }
            : {}),
          postalAddress: {
            countryCode: normalizeCountryCode(soc?.country) as CountryCode,
            ...(soc?.addressLine1 ? { line1: soc.addressLine1 } : {}),
            ...(soc?.postalCode ? { postCode: soc.postalCode } : {}),
            ...(soc?.city ? { city: soc.city } : {}),
          },
          // BT-34 : adresse électronique — SIREN dans l'annuaire (0225), à défaut l'email
          ...(sellerSiren
            ? { electronicAddress: { value: sellerSiren, schemeIdentifier: "0225" } }
            : soc?.email
            ? { electronicAddress: { value: soc.email, schemeIdentifier: "EM" } }
            : {}),
          // BT-31 : TVA intracommunautaire (interdit en catégorie O, BR-O-2)
          ...(sellerVat ? { taxRegistration: { vatIdentifier: sellerVat } } : {}),
        },
        buyer: {
          name: data.tenant.name,
          // BT-47 : SIREN de l'acheteur (personne morale ou entrepreneur individuel)
          ...(buyerSiren
            ? { organization: { registrationIdentifier: { value: buyerSiren, schemeIdentifier: "0002" } } }
            : {}),
          postalAddress: {
            countryCode: "FR",
            ...(buyerAddress.line1 ? { line1: buyerAddress.line1 } : {}),
            ...(buyerAddress.postCode ? { postCode: buyerAddress.postCode } : {}),
            ...(buyerAddress.city ? { city: buyerAddress.city } : {}),
          },
          // BT-49 : adresse électronique de l'acheteur
          ...(buyerSiren
            ? { electronicAddress: { value: buyerSiren, schemeIdentifier: "0225" } }
            : buyerEmail
            ? { electronicAddress: { value: buyerEmail, schemeIdentifier: "EM" } }
            : {}),
          // BT-48 : TVA intracommunautaire de l'acheteur
          ...(buyerVat ? { taxRegistration: { vatIdentifier: buyerVat } } : {}),
        },
      },

      // CII D22B impose le conteneur. Sans lieu vérifié, conserver R008 comme
      // avertissement visible (FNFE-MPE, France_RFE #18). Ni pays présumé
      // ni adresse du payeur ni date de facture ne prouvent le lieu ou la livraison.
      tradeDelivery: place ? { shipTo: { postalAddress: {
        line1: place.line1, postCode: place.postCode, city: place.city, countryCode: place.countryCode,
      } } } : {},

      // Règlement financier
      tradeSettlement: {
        currencyCode: "EUR",

        // Ventilation TVA par catégorie et taux (BG-23)
        vatBreakdown: vatBreakdown.map((vat) => ({
          calculatedAmount: vat.vatAmount,
          typeCode: "VAT",
          basisAmount: vat.basisHT,
          categoryCode: vat.category,
          ...(vat.category === "O" ? {} : { rateApplicablePercent: vat.vatRate }),
          // BT-120 / BT-121 : motif d'exonération obligatoire (BR-E-10, BR-O-10, G1.41)
          ...(vat.category !== "S"
            ? { exemptionReasonText: exemption.text, exemptionReasonCode: exemption.code }
            : {}),
          // BT-8 : option pour le paiement de la TVA d'après les débits (5 = date de facture)
          ...(vat.category === "S" && data.vatOnDebits ? { dueDateTypeCode: "5" } : {}),
        })) as SchemaVat[],

        // BG-14 : période de facturation (période de loyer)
        ...(data.periodStart || data.periodEnd
          ? {
              invoicingPeriod: {
                ...(data.periodStart ? { startDate: new Date(data.periodStart) } : {}),
                ...(data.periodEnd ? { endDate: new Date(data.periodEnd) } : {}),
              },
            }
          : {}),

        // Récapitulatif financier (BG-22) — recalculé depuis les lignes (BR-CO-10/13/15)
        monetarySummation: {
          lineTotalAmount: lineTotal,
          taxBasisTotalAmount: lineTotal,
          taxTotal: {
            amount: taxTotal,
            currencyCode: "EUR",
          },
          grandTotalAmount: grandTotal,
          ...(paid ? { paidAmount: paid } : {}),
          duePayableAmount: round(grandTotal - paid),
        },

        // BG-3 : facture d'origine d'un avoir (BT-25 / BT-26)
        ...(data.precedingInvoice?.number
          ? {
              precendingInvoices: [
                {
                  reference: data.precedingInvoice.number,
                  issueDate: new Date(data.precedingInvoice.issueDate),
                },
              ],
            }
          : {}),

        // L’avoir ne demande pas le règlement d’une nouvelle facture.
        paymentTerms: data.isAvoir
          ? { description: "Avoir : aucun paiement demandé au destinataire." }
          : { dueDate: new Date(data.dueDate) },
      },

      // Lignes de détail (BG-25)
      line: lines.map((invoiceLine, idx) => ({
        identifier: String(idx + 1),

        // Désignation (BT-153)
        tradeProduct: {
          name: invoiceLine.label,
        },

        // Prix unitaire net (BT-146)
        tradeAgreement: {
          netTradePrice: {
            chargeAmount: invoiceLine.unitPrice,
          },
        },

        // Quantité facturée (BT-129)
        tradeDelivery: {
          billedQuantity: {
            amount: invoiceLine.quantity,
            unitMeasureCode: "C62", // unité sans dimension
          },
        },

        // TVA de la ligne (BG-30)
        tradeSettlement: {
          tradeTax: {
            typeCode: "VAT",
            categoryCode: invoiceLine.category,
            ...(invoiceLine.category === "O" ? {} : { rateApplicablePercent: invoiceLine.vatRate }),
          },
          monetarySummation: {
            lineTotalAmount: invoiceLine.totalHT,
          },
        },
      })) as SchemaLine[],
    },
  } as InvoiceSchema;
}

// ---------------------------------------------------------------------------
// Utilitaires internes
// ---------------------------------------------------------------------------

function validInvoiceDate(value: string): boolean {
  // Date.parse accepte notamment un 31 février, qu’il roulerait en mars.
  const day = value.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}(?:T|$)/.test(value) && Number.isFinite(Date.parse(value))
    && Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0, 10) === day;
}

function isMoney(value: number): boolean {
  return Number.isSafeInteger(Math.round(value * 100)) && !hasSubCentFraction(value);
}

function cleanVatNumber(value: string | null | undefined): string | null {
  const cleaned = (value ?? "").replace(/\s+/g, "").toUpperCase();
  // BR-CO-9 : préfixe pays ISO 3166-1 alpha-2
  return /^[A-Z]{2}[A-Z0-9]{2,13}$/.test(cleaned) ? cleaned : null;
}

/** « 12 rue X 75001 Paris » → ligne, code postal, ville (adresse locataire en texte libre). */
function splitFrenchAddress(address: string | null | undefined): {
  line1?: string;
  postCode?: string;
  city?: string;
} {
  const value = (address ?? "").trim();
  if (!value) return {};
  const m = value.match(/^(.*?)[,\s]+(\d{5})\s+(.+)$/);
  if (!m) return { line1: value };
  return { line1: m[1].trim(), postCode: m[2], city: m[3].trim() };
}

interface VatBreakdownLine {
  category: VatCategory;
  vatRate: number;
  basisHT: number;
  vatAmount: number;
}

function computeVatBreakdown(
  lines: Array<{ category: VatCategory; vatRate: number; totalHT: number; vatAmount: number }>
): VatBreakdownLine[] {
  const map = new Map<string, VatBreakdownLine>();
  for (const line of lines) {
    const key = `${line.category}:${line.vatRate}`;
    const existing = map.get(key);
    if (existing) {
      existing.basisHT = round(existing.basisHT + line.totalHT);
      existing.vatAmount = round(existing.vatAmount + line.vatAmount);
    } else {
      map.set(key, {
        category: line.category,
        vatRate: line.vatRate,
        basisHT: line.totalHT,
        vatAmount: line.vatAmount,
      });
    }
  }
  return Array.from(map.values());
}
