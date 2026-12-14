/**
 * Générateur Factur-X (ZUGFeRD / CII) — Profil BASIC
 *
 * Produit un PDF/A-3b avec XML CII embarqué, conforme à la norme EN 16931
 * et aux données exigées par la réforme française de la facturation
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

import { zugferd } from "node-zugferd";
import { BASIC } from "node-zugferd/profile/basic";
import { createProfile } from "node-zugferd/profile";
import type { InvoicePdfData } from "@/lib/invoice-pdf";

// ---------------------------------------------------------------------------
// Profil BASIC corrigé
// ---------------------------------------------------------------------------

/**
 * node-zugferd 0.1.1-beta.1 ne déclare pas les clés BT-47-00 / BT-47 sur le bloc
 * « organisation » de l'acheteur : le masque du profil l'écarte et le SIREN de
 * l'acheteur (BT-47, obligatoire depuis le 1er septembre 2026) disparaît du XML.
 * On complète le schéma du profil (fusion `defu` : seules les clés absentes sont
 * ajoutées) pour que le bloc SpecifiedLegalOrganization de l'acheteur soit émis.
 */
const BASIC_FR = createProfile({
  ...BASIC,
  schema: {
    ...BASIC.schema,
    transaction: {
      ...BASIC.schema.transaction,
      shape: {
        ...BASIC.schema.transaction.shape,
        tradeAgreement: {
          shape: {
            buyer: {
              shape: {
                organization: {
                  key: "BT-47-00",
                  shape: { registrationIdentifier: { key: "BT-47" } },
                },
              },
            },
          },
        },
      },
    },
  } as typeof BASIC.schema,
});

// Instance partagée (profil BASIC — lignes de détail + ventilation TVA).
// Validation XSD désactivée ici (dépendance Java facultative) : les tests valident
// le XML produit contre le XSD Factur-X 1.07.3 BASIC fourni par node-zugferd.
const invoicer = zugferd({ profile: BASIC_FR as typeof BASIC, strict: false, logger: { disabled: true } });

/**
 * Type inféré depuis le profil BASIC.
 */
type BasicSchema = typeof invoicer.$Infer.Schema;
type VatCategory = "S" | "E" | "O";

// ---------------------------------------------------------------------------
// Données d'entrée
// ---------------------------------------------------------------------------

/**
 * Données propres à la facture électronique, en complément des données du PDF.
 * Toutes facultatives : sans elles le XML reste valide mais incomplet pour la réforme.
 */
export type EInvoiceExtras = {
  /** Acheteur (locataire) — identifiants pour BT-47, BT-48, BT-49. */
  buyer?: {
    siren?: string | null;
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
 * Convertit les données de la facture MyGestia en structure Factur-X BASIC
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

  return Buffer.from(pdfA);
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

/** Extrait un SIREN (9 chiffres, règle G1.89) d'un SIREN ou d'un SIRET. */
export function sirenFrom(value: string | null | undefined): string | null {
  if (!value) return null;
  const digits = value.replace(/\s+/g, "");
  if (!/^\d{9}(\d{5})?$/.test(digits)) return null;
  return digits.slice(0, 9);
}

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

export type VatExemption = {
  category: "E" | "O";
  /** BT-121 — code VATEX. */
  code: string;
  /** BT-120 — motif en clair. */
  text: string;
};

const LOCATIONS_MEUBLEES = new Set(["MEUBLE", "ETUDIANT", "MOBILITE", "SAISONNIER"]);
const BAUX_DROIT_REEL = new Set(["EMPHYTEOTIQUE", "CONSTRUCTION", "REHABILITATION", "BRS"]);

/**
 * Motif d'absence de TVA d'une ligne à 0 %.
 *
 * - Franchise en base : catégorie E, VATEX-FR-FRANCHISE (art. 293 B du CGI).
 * - Dépôt de garantie : catégorie O (hors champ — somme versée en garantie, pas la
 *   contrepartie d'une prestation).
 * - Loyers : catégorie E (exonération, art. 261 D du CGI) et non O : la location est
 *   une prestation de services dans le champ de la TVA, exonérée par la loi. Le code
 *   VATEX dépend du bail : 261 D 1° (rural), 1° bis (droit réel), 2° (locaux nus),
 *   4° (meublé à usage d'habitation).
 */
export function resolveVatExemption(input: {
  vatRegime?: string | null;
  invoiceType?: string | null;
  leaseType?: string | null;
}): VatExemption {
  if (input.vatRegime === "FRANCHISE") {
    return {
      category: "E",
      code: "VATEX-FR-FRANCHISE",
      text: "TVA non applicable, article 293 B du CGI",
    };
  }
  if (input.invoiceType === "DEPOT_DE_GARANTIE") {
    return {
      category: "O",
      code: "VATEX-EU-O",
      text: "Dépôt de garantie : somme hors du champ d'application de la TVA",
    };
  }
  const leaseType = input.leaseType ?? "";
  if (LOCATIONS_MEUBLEES.has(leaseType)) {
    return {
      category: "E",
      code: "VATEX-FR-CGI261D-4",
      text: "Exonération de TVA, article 261 D 4° du CGI (location de logement meublé à usage d'habitation)",
    };
  }
  if (leaseType === "RURAL") {
    return {
      category: "E",
      code: "VATEX-FR-CGI261D-1",
      text: "Exonération de TVA, article 261 D 1° du CGI (location de terres et bâtiments à usage agricole)",
    };
  }
  if (BAUX_DROIT_REEL.has(leaseType)) {
    return {
      category: "E",
      code: "VATEX-FR-CGI261D-1BIS",
      text: "Exonération de TVA, article 261 D 1° bis du CGI (location résultant d'un bail conférant un droit réel)",
    };
  }
  return {
    category: "E",
    code: "VATEX-FR-CGI261D-2",
    text: "Exonération de TVA, article 261 D 2° du CGI (location de locaux nus)",
  };
}

/** Catégorie de TVA d'une ligne (S si taxée, sinon motif d'exonération / hors champ). */
export function lineVatCategory(vatRate: number, exemption: VatExemption): VatCategory {
  return vatRate > 0 ? "S" : exemption.category;
}

// ---------------------------------------------------------------------------
// Construction du schéma BASIC selon les types node-zugferd
// ---------------------------------------------------------------------------

/** Mentions de paiement entre professionnels (art. L441-9 et L441-10 du Code de commerce). */
const NOTES_B2B = [
  {
    subjectCode: "PMD",
    content:
      "En cas de retard de paiement, pénalités au taux de refinancement de la BCE majoré de 10 points (art. L441-10 du Code de commerce), sauf stipulation contraire du bail.",
  },
  {
    subjectCode: "PMT",
    content: "Indemnité forfaitaire pour frais de recouvrement en cas de retard de paiement : 40 €.",
  },
  { subjectCode: "AAB", content: "Pas d'escompte pour paiement anticipé." },
] as const;

type SchemaLine = BasicSchema["transaction"]["line"][number];
type SchemaVat = NonNullable<BasicSchema["transaction"]["tradeSettlement"]["vatBreakdown"]>[number];
type CountryCode = BasicSchema["transaction"]["tradeAgreement"]["seller"]["postalAddress"]["countryCode"];

export function buildSchema(data: EInvoiceData): BasicSchema {
  const soc = data.society;

  // 380 = facture commerciale, 381 = avoir. Un avoir porte des montants positifs :
  // c'est le code 381 qui en donne le sens (les lignes d'avoir sont négatives en base).
  const typeCode: BasicSchema["typeCode"] = data.isAvoir ? "381" : "380";
  const sign = data.isAvoir && data.totalTTC < 0 ? -1 : 1;

  const exemption = resolveVatExemption({
    vatRegime: soc?.vatRegime,
    invoiceType: data.invoiceType,
    leaseType: data.leaseType,
  });

  const lines = data.lines.map((l) => ({
    label: l.label,
    totalHT: round(l.totalHT * sign),
    vatAmount: round((l.totalTTC - l.totalHT) * sign),
    vatRate: l.vatRate,
    category: lineVatCategory(l.vatRate, exemption),
  }));
  const hasOutOfScope = lines.some((l) => l.category === "O");

  const vatBreakdown = computeVatBreakdown(lines);
  const lineTotal = round(lines.reduce((sum, l) => sum + l.totalHT, 0));
  const taxTotal = round(vatBreakdown.reduce((sum, v) => sum + v.vatAmount, 0));
  const grandTotal = round(lineTotal + taxTotal);

  const sellerSiren = sirenFrom(soc?.siret);
  const buyerSiren = sirenFrom(data.buyer?.siren);
  const sellerVat = hasOutOfScope ? null : cleanVatNumber(soc?.vatNumber);
  const buyerVat = hasOutOfScope ? null : cleanVatNumber(data.buyer?.vatNumber);
  const buyerAddress = splitFrenchAddress(data.tenant.address);

  const notes: Array<{ content: string; subjectCode: string }> = [];
  if (buyerSiren) {
    notes.push({ subjectCode: "BAR", content: "B2B" });
    notes.push(...NOTES_B2B);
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
          name: soc?.name ?? "—",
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
            : data.buyer?.email
            ? { electronicAddress: { value: data.buyer.email, schemeIdentifier: "EM" } }
            : {}),
          // BT-48 : TVA intracommunautaire de l'acheteur
          ...(buyerVat ? { taxRegistration: { vatIdentifier: buyerVat } } : {}),
        },
      },

      // Livraison : sans objet pour une prestation de services (BG-13 vide)
      tradeDelivery: {},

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
          duePayableAmount: grandTotal,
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

        // Conditions de paiement (BT-9)
        paymentTerms: {
          dueDate: new Date(data.dueDate),
        },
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
            chargeAmount: invoiceLine.totalHT,
          },
        },

        // Quantité facturée (BT-129)
        tradeDelivery: {
          billedQuantity: {
            amount: 1,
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
  } as BasicSchema;
}

// ---------------------------------------------------------------------------
// Utilitaires internes
// ---------------------------------------------------------------------------

function round(n: number): number {
  return Math.round(n * 100) / 100;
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
