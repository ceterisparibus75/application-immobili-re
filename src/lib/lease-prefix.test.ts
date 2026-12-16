import { describe, expect, it } from "vitest";
import {
  DEFAULT_LEASE_PREFIX,
  deriveLeasePrefix,
  effectiveLeasePrefix,
  formatLeaseNumber,
  leasePrefixError,
  leasePrefixSchema,
  nextLeaseSequenceValue,
  normalizeLeasePrefixInput,
  previewNextLeaseNumber,
  updateLeasePrefixSchema,
} from "@/lib/lease-prefix";

describe("deriveLeasePrefix — préfixe proposé à partir du nom", () => {
  it.each([
    ["SCI Les Orchidées", "ORC"],
    ["MTG Holding", "MH"],
    ["SARL Dupont et Fils", "DF"],
    ["S.C.I. de la Gare", "GAR"],
    ["SAS L'Écluse d'Or", "EO"],
    ["Société Civile Immobilière Château-Rouge", "SCICR"],
    ["SCI 2024 Invest", "2I"],
    ["EURL Œuvre", "OEU"],
    ["sasu les jardins du lac", "JL"],
    ["Alpha Bravo Charlie Delta Echo Foxtrot Golf Hotel India Juliett Kilo", "ABCDEFGHIJ"],
  ])("%s → %s", (name, expected) => {
    expect(deriveLeasePrefix(name)).toBe(expected);
  });

  it("aucun préfixe valable : null (nom vide, formes juridiques seules, mot d'une lettre)", () => {
    expect(deriveLeasePrefix("")).toBeNull();
    expect(deriveLeasePrefix(null)).toBeNull();
    expect(deriveLeasePrefix("SCI")).toBeNull();
    expect(deriveLeasePrefix("SCI de la")).toBeNull();
    expect(deriveLeasePrefix("SCI X")).toBeNull();
  });

  it("le préfixe dérivé passe toujours la validation", () => {
    for (const name of ["SCI Les Orchidées", "MTG Holding", "Ma Foncière & Associés", "SCI 12"]) {
      const prefix = deriveLeasePrefix(name);
      if (prefix) expect(leasePrefixSchema.safeParse(prefix).success).toBe(true);
    }
  });
});

describe("effectiveLeasePrefix — préfixe enregistré, sinon dérivé, sinon BAIL", () => {
  it("préfixe enregistré prioritaire", () => {
    expect(effectiveLeasePrefix("MTGB", "SCI Les Orchidées")).toBe("MTGB");
  });
  it("préfixe vide : dérivé du nom", () => {
    expect(effectiveLeasePrefix(null, "SCI Les Orchidées")).toBe("ORC");
    expect(effectiveLeasePrefix("", "MTG Holding")).toBe("MH");
  });
  it("nom sans préfixe possible : BAIL", () => {
    expect(effectiveLeasePrefix(null, "SCI")).toBe(DEFAULT_LEASE_PREFIX);
    expect(effectiveLeasePrefix(null, null)).toBe("BAIL");
  });
});

describe("validation du préfixe (client et serveur)", () => {
  it.each(["AB", "ORC", "MTG2026", "ABCDEFGHIJ"])("accepte %s", (value) => {
    expect(leasePrefixError(value)).toBeNull();
    expect(updateLeasePrefixSchema.safeParse({ societyId: "s1", leasePrefix: value }).success).toBe(true);
  });
  it.each(["A", "ABCDEFGHIJK", "orc", "OR C", "OR-C", "ÉCO", "", "OR_C"])("refuse « %s »", (value) => {
    expect(leasePrefixError(value)).not.toBeNull();
    expect(updateLeasePrefixSchema.safeParse({ societyId: "s1", leasePrefix: value }).success).toBe(false);
  });
  it("saisie normalisée au fil de la frappe : majuscules, sans accent, espace ni tiret, 10 au plus", () => {
    expect(normalizeLeasePrefixInput("éco-loc 1")).toBe("ECOLOC1");
    expect(normalizeLeasePrefixInput("abcdefghijklm")).toBe("ABCDEFGHIJ");
  });
});

describe("compteur et aperçu", () => {
  it("même année : +1 ; autre année : remise à 1", () => {
    expect(nextLeaseSequenceValue({ nextLeaseNumber: 27, leaseNumberYear: 2026 }, 2026)).toBe(28);
    expect(nextLeaseSequenceValue({ nextLeaseNumber: 27, leaseNumberYear: 2026 }, 2027)).toBe(1);
    expect(nextLeaseSequenceValue({ nextLeaseNumber: null, leaseNumberYear: null }, 2026)).toBe(1);
    expect(nextLeaseSequenceValue({ nextLeaseNumber: null, leaseNumberYear: 2026 }, 2026)).toBe(1);
  });
  it("format PRÉFIXE-AAAA-NNNN", () => {
    expect(formatLeaseNumber("ORC", 2026, 28)).toBe("ORC-2026-0028");
    expect(formatLeaseNumber("MH", 2026, 12345)).toBe("MH-2026-12345");
  });
  it("aperçu « Prochain bail » : préfixe saisi + compteur de l'année", () => {
    const counter = { nextLeaseNumber: 27, leaseNumberYear: 2026 };
    expect(previewNextLeaseNumber("ORC", counter, new Date(2026, 11, 17))).toBe("ORC-2026-0028");
    expect(previewNextLeaseNumber("ORC", counter, new Date(2027, 0, 1))).toBe("ORC-2027-0001");
  });
  it("préfixe modifié en cours d'année : la suite continue (compteur par société et année, pas par préfixe)", () => {
    const counter = { nextLeaseNumber: 27, leaseNumberYear: 2026 };
    const now = new Date(2026, 11, 17);
    expect(previewNextLeaseNumber("BAIL", counter, now)).toBe("BAIL-2026-0028");
    expect(previewNextLeaseNumber("MTGB", counter, now)).toBe("MTGB-2026-0028");
  });
});
