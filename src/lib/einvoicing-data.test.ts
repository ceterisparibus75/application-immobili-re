// @vitest-environment node
import { describe, it, expect } from "vitest";
import { buildEInvoiceExtras, eInvoiceSubmissionBlocker, isPrivateIndividual, tenantSiren } from "./einvoicing-data";

describe("tenantSiren", () => {
  it("personne morale : SIREN renseigné en priorité", () => {
    expect(tenantSiren({ entityType: "PERSONNE_MORALE", siren: "111222333", siret: "98765432100011" })).toBe("111222333");
  });

  it("personne morale : SIREN tiré du SIRET à défaut", () => {
    expect(tenantSiren({ entityType: "PERSONNE_MORALE", siren: null, siret: "98765432100011" })).toBe("987654321");
  });

  it("entrepreneur individuel : SIREN tiré du SIRET d'auto-entrepreneur", () => {
    expect(tenantSiren({ entityType: "PERSONNE_PHYSIQUE", autoEntrepreneurSiret: "55512345600019" })).toBe("555123456");
  });

  it("particulier : pas de SIREN", () => {
    expect(tenantSiren({ entityType: "PERSONNE_PHYSIQUE", siret: "98765432100011" })).toBeNull();
  });

  it("identifiant invalide : pas de SIREN", () => {
    expect(tenantSiren({ entityType: "PERSONNE_MORALE", siret: "ABC" })).toBeNull();
  });
});

describe("buildEInvoiceExtras", () => {
  const tenant = {
    entityType: "PERSONNE_MORALE",
    siret: "98765432100011",
    vatNumber: "FR34987654321",
    email: "contact@corp.test",
    billingEmail: "factures@corp.test",
  };

  it("acheteur : SIREN, TVA et email de facturation", () => {
    const extras = buildEInvoiceExtras({ invoiceType: "APPEL_LOYER", tenant, lease: { leaseType: "COMMERCIAL_369" } });
    expect(extras.buyer).toEqual({ siren: "987654321", privateIndividual: false, vatNumber: "FR34987654321", email: "factures@corp.test" });
    expect(extras.leaseType).toBe("COMMERCIAL_369");
    expect(extras.precedingInvoice).toBeNull();
  });

  it("option TVA sur les débits : désactivée faute de donnée en base", () => {
    expect(buildEInvoiceExtras({ invoiceType: "APPEL_LOYER", tenant }).vatOnDebits).toBe(false);
  });

  it("avoir : facture d'origine trouvée via creditNoteFor (BT-25 / BT-26)", () => {
    const extras = buildEInvoiceExtras({
      invoiceType: "AVOIR",
      tenant,
      creditNoteFor: { invoiceNumber: "SCI-2026-0010", issueDate: new Date("2026-04-01T00:00:00.000Z") },
    });
    expect(extras.precedingInvoice).toEqual({ number: "SCI-2026-0010", issueDate: "2026-04-01T00:00:00.000Z" });
  });

  it("facture d'origine ignorée hors avoir ou sans numéro", () => {
    const origin = { invoiceNumber: null, issueDate: new Date() };
    expect(buildEInvoiceExtras({ invoiceType: "AVOIR", tenant, creditNoteFor: origin }).precedingInvoice).toBeNull();
  });
});

describe("eInvoiceSubmissionBlocker", () => {
  const base = {
    invoiceType: "APPEL_LOYER",
    vatRegime: "TVA",
    leaseType: "COMMERCIAL_369",
    buyerSiren: "987654321",
    lines: [{ vatRate: 20 }],
    hasOriginInvoice: false,
    hasPeriod: true,
  };

  it("facture B2B taxée : transmissible", () => {
    expect(eInvoiceSubmissionBlocker(base)).toBeNull();
  });

  it("quittance : refusée", () => {
    expect(eInvoiceSubmissionBlocker({ ...base, invoiceType: "QUITTANCE" })).toContain("quittance");
  });

  it("dépôt de garantie : refusé (hors champ)", () => {
    expect(eInvoiceSubmissionBlocker({ ...base, invoiceType: "DEPOT_DE_GARANTIE" })).toContain("hors du champ");
  });

  it("personne morale sans SIREN : refusée (G1.63)", () => {
    expect(eInvoiceSubmissionBlocker({ ...base, buyerSiren: null })).toContain("SIREN");
  });

  it("particulier, facture taxée (parking loué seul) : transmissible en B2C", () => {
    expect(eInvoiceSubmissionBlocker({ ...base, buyerSiren: null, privateIndividual: true, leaseType: null })).toBeNull();
  });

  it("particulier, loyer d'habitation exonéré : refusé (art. 290 I du CGI)", () => {
    const msg = eInvoiceSubmissionBlocker({
      ...base, buyerSiren: null, privateIndividual: true, leaseType: "HABITATION", lines: [{ vatRate: 0 }],
    });
    expect(msg).toContain("e-reporting");
  });

  it("loyer entièrement exonéré (261 D) : refusé (G2.32)", () => {
    expect(eInvoiceSubmissionBlocker({ ...base, leaseType: "HABITATION", lines: [{ vatRate: 0 }] })).toContain("261 D");
  });

  it("facture mixte (une ligne taxée) : transmissible", () => {
    expect(eInvoiceSubmissionBlocker({ ...base, lines: [{ vatRate: 20 }, { vatRate: 0 }] })).toBeNull();
  });

  it("franchise en base : transmissible (dans le champ de la réforme)", () => {
    expect(eInvoiceSubmissionBlocker({ ...base, vatRegime: "FRANCHISE", lines: [{ vatRate: 0 }] })).toBeNull();
  });

  it("avoir sans facture d'origine ni période : refusé", () => {
    expect(
      eInvoiceSubmissionBlocker({ ...base, invoiceType: "AVOIR", hasOriginInvoice: false, hasPeriod: false })
    ).toContain("facture qu'il annule");
  });

  it("avoir avec facture d'origine : transmissible", () => {
    expect(eInvoiceSubmissionBlocker({ ...base, invoiceType: "AVOIR", hasOriginInvoice: true, hasPeriod: false })).toBeNull();
  });
});

describe("isPrivateIndividual", () => {
  it("personne physique sans SIREN : particulier (B2C)", () => {
    expect(isPrivateIndividual({ entityType: "PERSONNE_PHYSIQUE" })).toBe(true);
  });
  it("entrepreneur individuel avec SIRET : professionnel", () => {
    expect(isPrivateIndividual({ entityType: "PERSONNE_PHYSIQUE", autoEntrepreneurSiret: "55512345600019" })).toBe(false);
  });
  it("personne morale, même sans SIREN : jamais un particulier", () => {
    expect(isPrivateIndividual({ entityType: "PERSONNE_MORALE" })).toBe(false);
  });
});
