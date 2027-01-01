// @vitest-environment node
import { describe, it, expect } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { createRequire } from "node:module";
import { PDFDocument } from "pdf-lib";

import {
  InvoiceDataError,
  generateFacturXml as generateRawXml,
  generateFacturX,
  resolveVatExemption,
  sirenFrom,
  normalizeCountryCode,
  type EInvoiceData,
} from "./einvoice-generator";

// XSD Factur-X 1.07.3 EN16931 livré avec node-zugferd
const require = createRequire(import.meta.url);
const XSD_EN16931 = join(dirname(require.resolve("node-zugferd")), "Factur-X_1.07.3_EN16931.xsd");
const HAS_XMLLINT = spawnSync("xmllint", ["--version"]).status === 0;

function validateAgainstXsd(xml: string): void {
  const dir = mkdtempSync(join(tmpdir(), "facturx-"));
  const file = join(dir, "factur-x.xml");
  try {
    writeFileSync(file, xml, "utf-8");
    execFileSync("xmllint", ["--noout", "--schema", XSD_EN16931, file], { stdio: "pipe" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** XML compacté (sans indentation entre balises) pour des assertions lisibles. */
async function generateFacturXml(data: EInvoiceData): Promise<string> {
  return (await generateRawXml(data)).replace(/>\s+</g, "><");
}

/** Contenu des éléments `ram:tag` du XML. */
function all(xml: string, tag: string): string[] {
  const re = new RegExp(`<ram:${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</ram:${tag}>`, "g");
  return Array.from(xml.matchAll(re), (m) => m[1]);
}
function one(xml: string, tag: string): string | undefined {
  return all(xml, tag)[0];
}

const SOCIETY = {
  name: "SCI Les Pins",
  siret: "12345678901234",
  email: "gestion@scilespins.fr",
  addressLine1: "12 rue de la Paix",
  postalCode: "75001",
  city: "Paris",
  country: "France",
  vatNumber: "FR12123456789",
  vatRegime: "TVA",
};

// Bail commercial avec option TVA, locataire société
const B2B_TAXED: EInvoiceData = {
  invoiceNumber: "SCI1-2026-0042",
  invoiceType: "APPEL_LOYER",
  issueDate: "2026-10-01T00:00:00.000Z",
  dueDate: "2026-10-05T00:00:00.000Z",
  periodStart: "2026-10-01T00:00:00.000Z",
  periodEnd: "2026-10-31T00:00:00.000Z",
  totalHT: 1200,
  totalVAT: 240,
  totalTTC: 1440,
  previousBalance: 0,
  isAvoir: false,
  society: SOCIETY,
  tenant: { name: "Boulangerie Martin SAS", address: "3 avenue Foch 69006 Lyon" },
  lines: [
    { label: "Loyer octobre 2026", totalHT: 1000, vatRate: 20, totalTTC: 1200 },
    { label: "Provision sur charges octobre 2026", totalHT: 200, vatRate: 20, totalTTC: 240 },
  ],
  payments: [],
  buyer: { siren: "98765432100011", vatNumber: "FR34987654321", email: "compta@martin.test" },
  leaseType: "COMMERCIAL_369",
};

// Bail d'habitation nu, loyer exonéré (art. 261 D 2° du CGI)
const EXEMPT_RESIDENTIAL: EInvoiceData = {
  ...B2B_TAXED,
  invoiceNumber: "SCI1-2026-0043",
  totalHT: 800,
  totalVAT: 0,
  totalTTC: 800,
  tenant: { name: "Jean Dupont", address: "5 rue du Parc 75011 Paris" },
  lines: [{ label: "Loyer octobre 2026", totalHT: 800, vatRate: 0, totalTTC: 800 }],
  buyer: { siren: null, email: "jean@example.com" },
  leaseType: "HABITATION",
};

const AVOIR: EInvoiceData = {
  ...B2B_TAXED,
  invoiceNumber: "SCI1AV-2026-0001",
  invoiceType: "AVOIR",
  isAvoir: true,
  totalHT: -1000,
  totalVAT: -200,
  totalTTC: -1200,
  lines: [{ label: "Annulation loyer octobre 2026", totalHT: -1000, vatRate: 20, totalTTC: -1200 }],
  precedingInvoice: { number: "SCI1-2026-0042", issueDate: "2026-10-01T00:00:00.000Z" },
};

const DEPOT: EInvoiceData = {
  ...B2B_TAXED,
  invoiceType: "DEPOT_DE_GARANTIE",
  totalHT: 2000,
  totalVAT: 0,
  totalTTC: 2000,
  lines: [{ label: "Dépôt de garantie", totalHT: 2000, vatRate: 0, totalTTC: 2000 }],
};

describe("generateFacturXml — validité XSD Factur-X 1.07.3 EN16931", () => {
  it.skipIf(!HAS_XMLLINT).each([
    ["facture B2B taxée", B2B_TAXED],
    ["loyer exonéré", EXEMPT_RESIDENTIAL],
    ["avoir", AVOIR],
    ["dépôt de garantie (hors champ)", DEPOT],
    ["option TVA sur les débits", { ...B2B_TAXED, vatOnDebits: true }],
  ] as Array<[string, EInvoiceData]>)("%s : le XML est valide", async (_label, data) => {
    const xml = await generateFacturXml(data);
    expect(() => validateAgainstXsd(xml)).not.toThrow();
  });
});

describe("generateFacturXml — données de la réforme 2026", () => {
  it("BT-30 : SIREN du vendeur (9 chiffres, schéma 0002) et non le SIRET", async () => {
    const xml = await generateFacturXml(B2B_TAXED);
    expect(one(xml, "SellerTradeParty")).toContain(
      '<ram:SpecifiedLegalOrganization><ram:ID schemeID="0002">123456789</ram:ID>'
    );
  });

  it("BT-34 : adresse électronique du vendeur = SIREN, schéma 0225", async () => {
    const xml = await generateFacturXml(B2B_TAXED);
    expect(one(xml, "SellerTradeParty")).toContain('<ram:URIID schemeID="0225">123456789</ram:URIID>');
  });

  it("BT-34 : à défaut de SIRET, l'email du vendeur (schéma EM)", async () => {
    const xml = await generateFacturXml({ ...B2B_TAXED, society: { ...SOCIETY, siret: null } });
    const seller = one(xml, "SellerTradeParty")!;
    expect(seller).toContain('<ram:URIID schemeID="EM">gestion@scilespins.fr</ram:URIID>');
    expect(seller).not.toContain("SpecifiedLegalOrganization");
  });

  it("BT-31 : numéro de TVA du vendeur", async () => {
    const xml = await generateFacturXml(B2B_TAXED);
    expect(one(xml, "SellerTradeParty")).toContain('<ram:ID schemeID="VA">FR12123456789</ram:ID>');
  });

  it("BT-40 : pays du vendeur en code ISO même si la société stocke « France »", async () => {
    const xml = await generateFacturXml(B2B_TAXED);
    expect(one(xml, "SellerTradeParty")).toContain("<ram:CountryID>FR</ram:CountryID>");
  });

  it("BT-47 : SIREN de l'acheteur extrait du SIRET (schéma 0002)", async () => {
    const xml = await generateFacturXml(B2B_TAXED);
    expect(one(xml, "BuyerTradeParty")).toContain(
      '<ram:SpecifiedLegalOrganization><ram:ID schemeID="0002">987654321</ram:ID>'
    );
  });

  it("BT-48 / BT-49 : TVA et adresse électronique (0225) de l'acheteur", async () => {
    const xml = await generateFacturXml(B2B_TAXED);
    const buyer = one(xml, "BuyerTradeParty")!;
    expect(buyer).toContain('<ram:ID schemeID="VA">FR34987654321</ram:ID>');
    expect(buyer).toContain('<ram:URIID schemeID="0225">987654321</ram:URIID>');
  });

  it("BT-49 : locataire particulier → email (schéma EM), pas de SIREN", async () => {
    const xml = await generateFacturXml(EXEMPT_RESIDENTIAL);
    const buyer = one(xml, "BuyerTradeParty")!;
    expect(buyer).not.toContain("SpecifiedLegalOrganization");
    expect(buyer).toContain('<ram:URIID schemeID="EM">jean@example.com</ram:URIID>');
  });

  it("BT-50/52/53/55 : adresse de l'acheteur découpée (ligne, code postal, ville, pays)", async () => {
    const xml = await generateFacturXml(B2B_TAXED);
    const address = one(one(xml, "BuyerTradeParty")!, "PostalTradeAddress")!;
    expect(address).toContain("<ram:PostcodeCode>69006</ram:PostcodeCode>");
    expect(address).toContain("<ram:LineOne>3 avenue Foch</ram:LineOne>");
    expect(address).toContain("<ram:CityName>Lyon</ram:CityName>");
    expect(address).toContain("<ram:CountryID>FR</ram:CountryID>");
  });

  it("BT-23 : cadre de facturation S1 (prestation de services)", async () => {
    const xml = await generateFacturXml(B2B_TAXED);
    expect(xml).toContain("<ram:BusinessProcessSpecifiedDocumentContextParameter><ram:ID>S1</ram:ID>");
  });

  it("BG-14 : période de facturation (période de loyer)", async () => {
    const xml = await generateFacturXml(B2B_TAXED);
    const period = one(xml, "BillingSpecifiedPeriod")!;
    expect(period).toContain('<udt:DateTimeString format="102">20261001</udt:DateTimeString>');
    expect(period).toContain('<udt:DateTimeString format="102">20261031</udt:DateTimeString>');
  });

  it("BT-8 : absent par défaut (TVA à l'encaissement)", async () => {
    const xml = await generateFacturXml(B2B_TAXED);
    expect(xml).not.toContain("DueDateTypeCode");
  });

  it("BT-8 : code 5 si option pour le paiement de la TVA d'après les débits", async () => {
    const xml = await generateFacturXml({ ...B2B_TAXED, vatOnDebits: true });
    expect(one(xml, "ApplicableHeaderTradeSettlement")).toContain(
      "<ram:DueDateTypeCode>5</ram:DueDateTypeCode>"
    );
  });

  it("notes B2B : traitement B2B (BAR), pénalités (PMD), indemnité de 40 € (PMT), escompte (AAB)", async () => {
    const xml = await generateFacturXml(B2B_TAXED);
    expect(all(xml, "SubjectCode")).toEqual(expect.arrayContaining(["BAR", "PMD", "PMT", "AAB"]));
    expect(xml).toContain("<ram:Content>B2B</ram:Content>");
  });

  it("pas de notes B2B pour un locataire particulier", async () => {
    const xml = await generateFacturXml(EXEMPT_RESIDENTIAL);
    expect(all(xml, "SubjectCode")).toEqual([]);
  });

  it("particulier, facture taxée : note BAR = B2C seule (e-reporting), sans pénalités ni SIREN", async () => {
    const xml = await generateFacturXml({
      ...B2B_TAXED,
      buyer: { siren: null, privateIndividual: true, vatNumber: null, email: "particulier@exemple.test" },
    });
    expect(all(xml, "SubjectCode")).toEqual(["BAR"]);
    expect(xml).toContain("<ram:Content>B2C</ram:Content>");
    expect(one(xml, "BuyerTradeParty")).not.toContain('schemeID="0002"');
  });
});

describe("generateFacturXml — TVA", () => {
  it("regroupe les lignes de même catégorie et taux (BG-23)", async () => {
    const xml = await generateFacturXml(B2B_TAXED);
    const taxes = all(one(xml, "ApplicableHeaderTradeSettlement")!, "ApplicableTradeTax");
    expect(taxes).toHaveLength(1);
    expect(taxes[0]).toContain("<ram:BasisAmount>1200</ram:BasisAmount>");
    expect(taxes[0]).toContain("<ram:CalculatedAmount>240</ram:CalculatedAmount>");
    expect(taxes[0]).toContain("<ram:CategoryCode>S</ram:CategoryCode>");
  });

  it("totaux cohérents (BR-CO-10/13/15)", async () => {
    const xml = await generateFacturXml(B2B_TAXED);
    const sums = one(xml, "SpecifiedTradeSettlementHeaderMonetarySummation")!;
    expect(sums).toContain("<ram:LineTotalAmount>1200</ram:LineTotalAmount>");
    expect(sums).toContain("<ram:TaxBasisTotalAmount>1200</ram:TaxBasisTotalAmount>");
    expect(sums).toContain('<ram:TaxTotalAmount currencyID="EUR">240</ram:TaxTotalAmount>');
    expect(sums).toContain("<ram:GrandTotalAmount>1440</ram:GrandTotalAmount>");
    expect(sums).toContain("<ram:DuePayableAmount>1440</ram:DuePayableAmount>");
  });

  it("BR-E-10 / G1.41 : catégorie E avec motif (BT-120) ET code (BT-121) d'exonération", async () => {
    const xml = await generateFacturXml(EXEMPT_RESIDENTIAL);
    const tax = one(one(xml, "ApplicableHeaderTradeSettlement")!, "ApplicableTradeTax")!;
    expect(tax).toContain("<ram:CategoryCode>E</ram:CategoryCode>");
    expect(tax).toContain("<ram:ExemptionReasonCode>VATEX-FR-CGI261D-2</ram:ExemptionReasonCode>");
    expect(tax).toContain("article 261 D 2° du CGI");
    expect(tax).toContain("<ram:RateApplicablePercent>0</ram:RateApplicablePercent>");
    expect(tax).toContain("<ram:CalculatedAmount>0</ram:CalculatedAmount>");
  });

  it("ventilation mixte : une catégorie S sans motif et une catégorie E avec motif", async () => {
    const xml = await generateFacturXml({
      ...B2B_TAXED,
      totalHT: 1500, totalVAT: 200, totalTTC: 1700,
      lines: [
        { label: "Loyer bureau", totalHT: 1000, vatRate: 20, totalTTC: 1200 },
        { label: "Loyer logement de fonction", totalHT: 500, vatRate: 0, totalTTC: 500 },
      ],
    });
    const taxes = all(one(xml, "ApplicableHeaderTradeSettlement")!, "ApplicableTradeTax");
    expect(taxes).toHaveLength(2);
    expect(taxes.some((t) => t.includes("<ram:CategoryCode>E</ram:CategoryCode>") && t.includes("ExemptionReasonCode"))).toBe(true);
    expect(taxes.some((t) => t.includes("<ram:CategoryCode>S</ram:CategoryCode>") && !t.includes("ExemptionReason"))).toBe(true);
  });

  it("franchise en base : VATEX-FR-FRANCHISE", async () => {
    const xml = await generateFacturXml({
      ...EXEMPT_RESIDENTIAL,
      society: { ...SOCIETY, vatRegime: "FRANCHISE" },
    });
    expect(xml).toContain("<ram:ExemptionReasonCode>VATEX-FR-FRANCHISE</ram:ExemptionReasonCode>");
    expect(xml).toContain("293 B du CGI");
  });

  it("dépôt de garantie : catégorie O, sans taux ni numéro de TVA (BR-O-2, BR-O-5)", async () => {
    const xml = await generateFacturXml(DEPOT);
    expect(xml).toContain("<ram:CategoryCode>O</ram:CategoryCode>");
    expect(xml).toContain("<ram:ExemptionReasonCode>VATEX-EU-O</ram:ExemptionReasonCode>");
    expect(xml).not.toContain("RateApplicablePercent");
    expect(xml).not.toContain('schemeID="VA"');
  });
});

describe("generateFacturXml — avoirs (TypeCode 381)", () => {
  it("code type 381", async () => {
    const xml = await generateFacturXml(AVOIR);
    expect(xml).toContain("<ram:TypeCode>381</ram:TypeCode>");
  });

  it("montants positifs (lignes négatives en base)", async () => {
    const xml = await generateFacturXml(AVOIR);
    expect(xml).not.toMatch(/Amount[^>]*>-/);
    expect(one(xml, "SpecifiedTradeSettlementHeaderMonetarySummation")).toContain(
      "<ram:GrandTotalAmount>1200</ram:GrandTotalAmount>"
    );
    expect(one(xml, "IncludedSupplyChainTradeLineItem")).toContain(
      "<ram:LineTotalAmount>1000</ram:LineTotalAmount>"
    );
  });

  it("BT-25 / BT-26 : référence à la facture d'origine", async () => {
    const xml = await generateFacturXml(AVOIR);
    const ref = one(xml, "InvoiceReferencedDocument")!;
    expect(ref).toContain("<ram:IssuerAssignedID>SCI1-2026-0042</ram:IssuerAssignedID>");
    expect(ref).toContain('<qdt:DateTimeString format="102">20261001</qdt:DateTimeString>');
  });

  it("facture normale : code 380, sans référence antérieure", async () => {
    const xml = await generateFacturXml(B2B_TAXED);
    expect(xml).toContain("<ram:TypeCode>380</ram:TypeCode>");
    expect(xml).not.toContain("InvoiceReferencedDocument");
  });
});

describe("règles utilitaires", () => {
  it("sirenFrom : SIREN depuis SIRET ou SIREN, null si invalide", () => {
    expect(sirenFrom("12345678901234")).toBe("123456789");
    expect(sirenFrom("123 456 789")).toBe("123456789");
    expect(sirenFrom("1234")).toBeNull();
    expect(sirenFrom(null)).toBeNull();
  });

  it("normalizeCountryCode", () => {
    expect(normalizeCountryCode("France")).toBe("FR");
    expect(normalizeCountryCode("be")).toBe("BE");
    expect(normalizeCountryCode(null)).toBe("FR");
  });

  it.each([
    ["HABITATION", "VATEX-FR-CGI261D-2"],
    ["COMMERCIAL_369", "VATEX-FR-CGI261D-2"],
    ["MEUBLE", "VATEX-FR-CGI261D-4"],
    ["SAISONNIER", "VATEX-FR-CGI261D-4"],
    ["RURAL", "VATEX-FR-CGI261D-1"],
    ["EMPHYTEOTIQUE", "VATEX-FR-CGI261D-1BIS"],
  ])("resolveVatExemption : bail %s → %s", (leaseType, code) => {
    const exemption = resolveVatExemption({ vatRegime: "TVA", invoiceType: "APPEL_LOYER", leaseType });
    expect(exemption.category).toBe("E");
    expect(exemption.code).toBe(code);
    expect(exemption.text).toContain("261 D");
  });
});

describe("generateFacturX", () => {
  async function blankPdf(): Promise<Buffer> {
    const doc = await PDFDocument.create();
    doc.addPage();
    return Buffer.from(await doc.save());
  }

  it("retourne un PDF contenant le XML factur-x.xml", async () => {
    const result = await generateFacturX(await blankPdf(), B2B_TAXED);
    expect(Buffer.isBuffer(result)).toBe(true);
    expect(result.subarray(0, 5).toString()).toBe("%PDF-");
    expect(result.toString("latin1")).toContain("factur-x.xml");
  });

  it("intitule le document « Avoir » pour un avoir", async () => {
    const result = await generateFacturX(await blankPdf(), AVOIR);
    const doc = await PDFDocument.load(result);
    expect(doc.getTitle()).toBe(`Avoir ${AVOIR.invoiceNumber}`);
  });

  it("refuse un vendeur absent sans créer de nom fictif", async () => {
    await expect(generateFacturX(await blankPdf(), { ...EXEMPT_RESIDENTIAL, society: null })).rejects.toThrow("vendeur");
  });
});

describe("EN 16931 — montants et cohérence de la pièce", () => {
  it("annonce le profil réel et conserve la quantité et le prix au millième", async () => {
    const xml = await generateFacturXml({
      ...B2B_TAXED,
      totalHT: 100, totalVAT: 20, totalTTC: 120,
      lines: [{ label: "3 index", quantity: 3, unitPrice: 33.333, totalHT: 100, vatRate: 20, totalTTC: 120 }],
    });
    expect(xml).toContain("<ram:ID>urn:cen.eu:en16931:2017</ram:ID>");
    expect(one(xml, "BilledQuantity")).toBe("3");
    expect(one(xml, "ChargeAmount")).toBe("33.333");
    expect(one(xml, "LineTotalAmount")).toBe("100");
  });

  it("porte une remise par quantité négative sans prix négatif", async () => {
    const xml = await generateFacturXml({
      ...B2B_TAXED,
      totalHT: 980, totalVAT: 196, totalTTC: 1176,
      lines: [B2B_TAXED.lines[0], { label: "Remise", quantity: 2, unitPrice: -10, totalHT: -20, vatRate: 20, totalTTC: -24 }],
    });
    expect(all(xml, "BilledQuantity")).toEqual(["1", "-2"]);
    expect(all(xml, "ChargeAmount")).toEqual(["1000", "10"]);
    expect(one(xml, "GrandTotalAmount")).toBe("1176");
  });

  it("avoir signé en base et avoir positif donnent les mêmes montants et quantités", async () => {
    const negative = await generateFacturXml({
      ...AVOIR, lines: [{ ...AVOIR.lines[0], quantity: 4, unitPrice: -250 }],
    });
    const positive = await generateFacturXml({
      ...AVOIR, totalHT: 1000, totalVAT: 200, totalTTC: 1200,
      lines: [{ ...AVOIR.lines[0], quantity: 4, unitPrice: 250, totalHT: 1000, totalTTC: 1200 }],
    });
    expect(negative).toBe(positive);
    expect(one(negative, "BilledQuantity")).toBe("4");
    expect(one(negative, "ChargeAmount")).toBe("250");
    expect(negative).not.toContain("DueDateDateTime");
    expect(one(negative, "SpecifiedTradePaymentTerms")).toContain("aucun paiement demandé");
  });

  it("ne déduit ni le solde antérieur ni les versements postérieurs de la facture", async () => {
    const xml = await generateFacturXml({
      ...B2B_TAXED, previousBalance: 400,
      payments: [{ paidAt: "2026-09-10", amount: 40.01 }, { paidAt: "2026-10-12", amount: 50 }],
    });
    expect(one(xml, "TotalPrepaidAmount")).toBe("40.01");
    expect(one(xml, "DuePayableAmount")).toBe("1399.99");
    if (HAS_XMLLINT) validateAgainstXsd(xml);
  });

  it.each([
    { lines: [] },
    { tenant: { name: "---" } },
    { totalHT: 1199.99 },
    { payments:[{paidAt:"2026-09-10",amount:1440.01}] },
    { lines:[{...B2B_TAXED.lines[0],quantity:1,unitPrice:1000.0000001},B2B_TAXED.lines[1]] },
    { totalVAT: 240.01 },
    { totalTTC: 1440.01 },
    { society: { ...SOCIETY, vatNumber: null } },
    { lines: [{ ...B2B_TAXED.lines[0], quantity: 2, unitPrice: 501 }, B2B_TAXED.lines[1]] },
    { lines: [{ ...B2B_TAXED.lines[0], quantity: 2 }, B2B_TAXED.lines[1]] },
    { lines: [{ ...B2B_TAXED.lines[0], vatRate: 10 }, B2B_TAXED.lines[1]] },
    { lines: [{ ...B2B_TAXED.lines[0], quantity: NaN }, B2B_TAXED.lines[1]] },
    { issueDate: "inconnue" },
    { issueDate: "2027-02-29" },
    { ...AVOIR, precedingInvoice: { number: "F-2", issueDate: "2026-10-02" } },
    { periodEnd: "2025-12-01" },
    { ...AVOIR, precedingInvoice: null, periodStart: null, periodEnd: null },
  ])("suspend une donnée incohérente sans modifier les totaux, cas %#", async overrides => {
    await expect(generateFacturXml({ ...B2B_TAXED, ...overrides })).rejects.toThrow(InvoiceDataError);
  });

  it("signale un centime de TVA d’écart entre les lignes et le cumul au même taux", async () => {
    const line = { label: "Fraction", totalHT: 0.02, vatRate: 20, totalTTC: 0.02 };
    await expect(generateFacturXml({
      ...B2B_TAXED, lines: [line, line], totalHT: 0.04, totalVAT: 0, totalTTC: 0.04,
    })).rejects.toThrow("écart d’arrondi");
  });
});

describe("Séparation des circuits au rendu et à la transmission", () => {
  it.each([
    { buyer: { privateIndividual: true } },
    { buyer: { privateIndividual: true, email: " " } },
    { buyer: { privateIndividual: true, email: "invalide" } },
    { buyer: { privateIndividual: false, siren: null } },
    { buyer: { privateIndividual: false, siren: "123" } },
    { buyer: { privateIndividual: true, siren: "987654321" } },
    { buyer: { privateIndividual: true, vatNumber: "FR34987654321" } },
    { buyer: { privateIndividual: true }, tenant: { ...B2B_TAXED.tenant, siren: "987654321" } },
    { buyer: { privateIndividual: true }, reviewedPayment: "professional" as const },
  ])("rejette les données incohérentes %j", async fields => {
    const data = { ...B2B_TAXED, ...fields };
    await expect(generateRawXml(data)).rejects.toThrow(InvoiceDataError);
    await expect(generateFacturX(Buffer.alloc(0), data)).rejects.toThrow(InvoiceDataError);
  });
});
