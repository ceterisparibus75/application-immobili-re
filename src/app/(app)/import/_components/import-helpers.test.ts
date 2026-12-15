/// @vitest-environment node
import { describe, expect, it } from "vitest";
import { aiToForm, buildImportInput, emptyReview } from "./import-helpers";
import type { ReviewForm } from "./import-types";

function commercialForm(overrides: Partial<ReviewForm["bail"]> = {}): ReviewForm {
  const form = emptyReview();
  form.immeuble = { name: "Immeuble", addressLine1: "1 rue", city: "Paris", postalCode: "75001", buildingType: "COMMERCE" };
  form.lot = { ...form.lot, number: "A1", area: "50" };
  form.locataire = { ...form.locataire, companyName: "ACME", email: "a@acme.fr" };
  form.bail = { ...form.bail, startDate: "2026-01-01", baseRentHT: "1000", ...overrides };
  return form;
}

describe("buildImportInput — TVA saisie (A208)", () => {
  it("garde une TVA de 0 % : 1 000 € HT restent 1 000 € TTC (et non 1 200 €)", () => {
    const input = buildImportInput(commercialForm({ vatApplicable: true, vatRate: "0" }), {});
    expect(input.lease.vatRate).toBe(0);
    const ttc = input.lease.baseRentHT * (1 + input.lease.vatRate / 100);
    expect(ttc).toBe(1000);
  });

  it("garde une TVA de 0 % sur les honoraires de gestion", () => {
    const input = buildImportInput(
      commercialForm({ isThirdPartyManaged: true, managementFeeValue: "8", managementFeeVatRate: "0" }),
      {},
    );
    expect(input.lease.managementFeeVatRate).toBe(0);
  });

  it("taux absent : défaut du type de bail (20 % en commercial, 0 % en habitation)", () => {
    expect(buildImportInput(commercialForm({ vatRate: "" }), {}).lease.vatRate).toBe(20);
    const habitation = buildImportInput(commercialForm({ leaseType: "HABITATION", vatApplicable: false, vatRate: "" }), {});
    expect(habitation.lease.vatRate).toBe(0);
    expect(habitation.lease.vatApplicable).toBe(false);
  });

  it("honoraires sans taux saisi : 20 %", () => {
    const input = buildImportInput(
      commercialForm({ isThirdPartyManaged: true, managementFeeValue: "8", managementFeeVatRate: "" }),
      {},
    );
    expect(input.lease.managementFeeVatRate).toBe(20);
  });
});

describe("aiToForm — TVA lue par l'IA (A208)", () => {
  it("bail d'habitation sans TVA indiquée : aucune TVA par défaut", () => {
    const form = aiToForm({ bail: { leaseType: "HABITATION", startDate: "2026-01-01", baseRentHT: 800 } });
    expect(form.bail.vatApplicable).toBe(false);
    expect(form.bail.vatRate).toBe("0");
  });

  it("TVA de 0 % lue : conservée", () => {
    const form = aiToForm({ bail: { leaseType: "COMMERCIAL_369", vatApplicable: true, vatRate: 0 } });
    expect(form.bail.vatRate).toBe("0");
  });

  it("bail commercial sans TVA indiquée : 20 % par défaut", () => {
    const form = aiToForm({ bail: { leaseType: "COMMERCIAL_369" } });
    expect(form.bail.vatApplicable).toBe(true);
    expect(form.bail.vatRate).toBe("20");
  });
});
