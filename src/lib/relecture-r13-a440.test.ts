// Relecture adverse R13 (16/12/2026) des commits 79b5079d et 7dc14708.
import { describe, expect, it } from "vitest";
import { getLeaseLegalIssues } from "@/validations/lease-legal";
import { countLeasesEndingSoon } from "./daily-digest";

const utc = (s: string) => new Date(`${s}T00:00:00.000Z`);

describe("TVA d'une colocation déclarée vide : règle de l'habitation nue", () => {
  const coloc = { leaseType: "COLOCATION" as const, baseRentHT: 800, depositAmount: 800, durationMonths: 36, vatApplicable: true, landlordNaturalPerson: true };

  it("vide : TVA refusée comme pour un bail d'habitation (art. 261 D du CGI)", () => {
    const r = getLeaseLegalIssues({ ...coloc, isFurnished: false });
    expect(r.errorCodes).toContain("VAT");
    expect(r.warnings.join(" ")).not.toContain("Location meublée");
  });

  it("meublée : avertissement de la location meublée, inchangé", () => {
    const r = getLeaseLegalIssues({ ...coloc, durationMonths: 12, isFurnished: true });
    expect(r.errorCodes).not.toContain("VAT");
    expect(r.warnings.some((w) => w.startsWith("Location meublée"))).toBe(true);
  });
});

describe("sous-location vide, qualité du bailleur inconnue", () => {
  it("durée minimale la plus prudente : 6 ans, et non 3", () => {
    const base = { leaseType: "SOUS_LOCATION" as const, baseRentHT: 800, depositAmount: 0, isFurnished: false };
    expect(getLeaseLegalIssues({ ...base, durationMonths: 48, landlordNaturalPerson: null }).warnings[0]).toContain("6 ans");
    expect(getLeaseLegalIssues({ ...base, durationMonths: 48, landlordNaturalPerson: true }).warnings).toEqual([]);
  });
});

describe("art. 22 : loyer payable d'avance pour plus de deux mois", () => {
  it("dépôt jamais refusé d'office (paiement mensuel demandé par le locataire, art. 7, inconnu) : avertissement", () => {
    const r = getLeaseLegalIssues({
      leaseType: "HABITATION", baseRentHT: 2400, depositAmount: 800, durationMonths: 36,
      paymentFrequency: "TRIMESTRIEL", billingTerm: "A_ECHOIR", landlordNaturalPerson: true,
    });
    expect(r.errorCodes).not.toContain("DEPOSIT_ADVANCE");
    expect(r.warnings.some((w) => w.includes("art. 7"))).toBe(true);
  });
});

describe("récapitulatif quotidien : baux arrivant à échéance", () => {
  const now = new Date("2026-12-16T10:00:00Z");
  const lease = {
    leaseType: "HABITATION", status: "EN_COURS", startDate: utc("2024-01-05"), endDate: utc("2027-01-05"),
    durationMonths: 36, exitDate: null as Date | null, naturalPersonLessor: true, isFurnished: null,
  };

  it("terme dans 20 jours : compté", () => {
    expect(countLeasesEndingSoon([lease], now)).toBe(1);
  });

  it("sortie programmée avant le terme : le bail finit par la sortie, il n'est pas compté", () => {
    expect(countLeasesEndingSoon([{ ...lease, exitDate: utc("2026-12-31") }], now)).toBe(0);
  });

  it("sortie programmée au jour du terme : toujours compté", () => {
    expect(countLeasesEndingSoon([{ ...lease, exitDate: utc("2027-01-05") }], now)).toBe(1);
  });
});
