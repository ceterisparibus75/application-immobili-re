// Relecture adverse R16 (17/12/2026) et décision du 17/12/2026 « Retirer la majoration ».
// Sous-location : la loi du 6 juillet 1989 ne s'applique pas au contrat, hors son
// art. 8 (« Les autres dispositions de la présente loi ne sont pas applicables au
// contrat de sous-location », LEGIARTI000028806569).
// 1. Pas de majoration de 10 % de l'art. 22 pour restitution tardive du dépôt.
// 2. Notification d'échéance : délai de prudence, sans « Congé du bailleur » ni
//    « Préavis du locataire », rappel au titre neutre, issue au terme selon le contrat.
// 3. Courriers types de congé (art. 15) : mention qu'ils ne conviennent pas à une
//    sous-location.
// 4. Décision du 17/12/2026 « Estimation signalée » : terme reconduit et durées de
//    référence (art. 10 et 25-7) d'une sous-location présentés comme une estimation.
import { describe, expect, it } from "vitest";
import { computeDepositLatePenalty, computeDepositSettlement, isLoi1989Lease } from "./lease-exit";
import { formatLeaseRenewalAlert, getLeaseRenewalAlert } from "./lease-renewal-alert";
import type { LeaseTermInput } from "./lease-term";
import { BUILTIN_TEMPLATES } from "./letter-templates";
import { getLeaseTermStatus } from "./lease-term";
import { SUBLEASE_ESTIMATE_NOTE } from "./lease-furnished";
import { getLeaseLegalIssues } from "@/validations/lease-legal";

const utc = (s: string) => new Date(`${s}T00:00:00.000Z`);

describe("majoration de restitution tardive du dépôt (art. 22)", () => {
  const late = { monthlyRentHT: 800, dueDate: utc("2026-01-10"), referenceDate: utc("2026-03-15") };

  it("sous-location : aucune majoration (art. 8), meublée ou vide", () => {
    expect(isLoi1989Lease("SOUS_LOCATION")).toBe(false);
    expect(computeDepositLatePenalty({ ...late, leaseType: "SOUS_LOCATION" })).toEqual({ monthsLate: 0, amount: 0 });
  });

  it("colocation : majoration maintenue (10 % du loyer par mois commencé)", () => {
    expect(isLoi1989Lease("COLOCATION")).toBe(true);
    expect(computeDepositLatePenalty({ ...late, leaseType: "COLOCATION" })).toEqual({ monthsLate: 3, amount: 240 });
  });

  it("solde de tout compte d'une sous-location en retard : majoration nulle", () => {
    const params = {
      monthlyRentHT: 800,
      depositAmount: 800,
      movements: [{ id: "m-1", type: "ENCAISSEMENT", amount: 800, reason: null, createdAt: utc("2025-01-01") }],
      depositRefundDueDate: utc("2026-01-10"),
      tenantBalance: 0,
      draftInvoicesTTC: 0,
      now: utc("2026-03-15"),
    };
    const sub = computeDepositSettlement({ ...params, leaseType: "SOUS_LOCATION" });
    expect(sub.latePenalty.amount).toBe(0);
    expect(sub.statement.latePenalty).toBe(0);
    expect(sub.statement.remainingToRefund).toBe(800);
    const coloc = computeDepositSettlement({ ...params, leaseType: "COLOCATION" });
    expect(coloc.statement.latePenalty).toBe(240);
  });
});

describe("notification d'échéance d'une sous-location", () => {
  const sub: LeaseTermInput = {
    leaseType: "SOUS_LOCATION",
    status: "EN_COURS",
    startDate: utc("2026-01-01"),
    endDate: utc("2027-07-01"),
    durationMonths: 18,
    exitDate: null,
    naturalPersonLessor: true,
    isFurnished: true,
  };
  const ctx = { tenantName: "Jean Dupont", lotLabel: "lot A1, Les Lilas" };

  it("première alerte : message complet, sans délai légal annoncé", () => {
    const now = utc("2026-12-01");
    const alert = getLeaseRenewalAlert(sub, now)!;
    expect(alert.stage).toBe("ALERTE");
    expect(formatLeaseRenewalAlert(alert, ctx, now)).toEqual({
      title: "Échéance du bail dans 212 jours",
      message:
        "Le bail de Jean Dupont (lot A1, Les Lilas) arrive à échéance le 01/07/2027. " +
        // Relecture R17 : fin du bail principal non prise en compte (art. 8).
        "La fin du bail principal, qui met fin à la sous-location (art. 8 de la loi de 1989), n'est pas prise en compte. " +
        "Délai de prudence retenu : 6 mois avant le terme (vérifiez les délais du contrat de sous-location). " +
        "Base : délai de prudence ; délais prévus au contrat de sous-location (art. 8 de la loi du 6 juillet 1989). " +
        "À défaut de congé, le sort du bail au terme dépend du contrat de sous-location.",
    });
  });

  it("rappel : titre neutre, jamais « congé du bailleur à délivrer »", () => {
    const now = utc("2026-12-20");
    const alert = getLeaseRenewalAlert(sub, now)!;
    expect(alert.stage).toBe("RAPPEL");
    const { title, message } = formatLeaseRenewalAlert(alert, ctx, now);
    expect(title).toBe("Rappel : échéance de la sous-location à examiner");
    expect(message).not.toMatch(/Congé du bailleur|Préavis du locataire|reconduit tacitement/);
    expect(message).toContain("Délai de prudence retenu : 6 mois avant le terme (vérifiez les délais du contrat de sous-location).");
  });

  it("sous-location vide : même message", () => {
    const now = utc("2026-12-01");
    const a = formatLeaseRenewalAlert(getLeaseRenewalAlert({ ...sub, isFurnished: false }, now)!, ctx, now);
    const b = formatLeaseRenewalAlert(getLeaseRenewalAlert(sub, now)!, ctx, now);
    expect(a).toEqual(b);
  });

  it("autres baux inchangés : colocation vide (art. 15 I)", () => {
    const now = utc("2026-12-01");
    const alert = getLeaseRenewalAlert({ ...sub, leaseType: "COLOCATION", isFurnished: false, durationMonths: 36, endDate: utc("2027-06-01") }, now)!;
    const { message } = formatLeaseRenewalAlert(alert, ctx, now);
    expect(message).toContain("Congé du bailleur : 6 mois avant le terme");
    expect(message).toContain("Préavis du locataire : 3 mois.");
  });
});

describe("bail dérogatoire (autre règle sans délai légal)", () => {
  it("ni congé ni préavis annoncés, rappel au titre neutre (message reformulé en R17 : relecture-r17-a440.test.ts)", () => {
    const lease: LeaseTermInput = {
      leaseType: "DEROGATOIRE", status: "EN_COURS", startDate: utc("2025-07-01"), endDate: utc("2027-06-30"),
      durationMonths: 24, exitDate: null, naturalPersonLessor: false, isFurnished: null,
    };
    const ctx = { tenantName: "SARL Dupont", lotLabel: "lot B2" };
    const alertNow = utc("2026-12-15");
    const { message } = formatLeaseRenewalAlert(getLeaseRenewalAlert(lease, alertNow)!, ctx, alertNow);
    expect(message).not.toMatch(/Congé du bailleur|Préavis du locataire/);
    expect(message).toContain("L145-5");
    const reminderNow = utc("2026-12-20");
    const reminder = getLeaseRenewalAlert(lease, reminderNow)!;
    expect(reminder.stage).toBe("RAPPEL");
    expect(formatLeaseRenewalAlert(reminder, ctx, reminderNow).title).toBe("Rappel : échéance du bail dérogatoire à examiner");
  });
});

describe("courriers types de congé (art. 15)", () => {
  it("congé pour vente et pour reprise : mention « ne convient pas à une sous-location (art. 8) »", () => {
    for (const id of ["conge_bailleur_vente", "conge_bailleur_reprise"]) {
      const template = BUILTIN_TEMPLATES.find((t) => t.id === id)!;
      expect(template.description).toContain("Ne convient pas à une sous-location");
      expect(template.description).toContain("art. 8");
    }
  });
});

describe("sous-location : terme et durées présentés comme une estimation (décision du 17/12/2026)", () => {
  const NOTE = "estimation, à vérifier selon le contrat de sous-location (l'art. 8 de la loi de 1989 écarte les art. 10 et 25-7)";

  it("mention exacte", () => {
    expect(SUBLEASE_ESTIMATE_NOTE).toBe(NOTE);
  });

  it("terme reconduit : calculé, libellé « Reconduction estimée » et mention d'estimation", () => {
    const lease: LeaseTermInput = {
      leaseType: "SOUS_LOCATION", status: "EN_COURS", startDate: utc("2024-01-01"), endDate: utc("2025-01-01"),
      durationMonths: 12, exitDate: null, naturalPersonLessor: true, isFurnished: true,
    };
    const term = getLeaseTermStatus(lease, utc("2025-06-01"));
    expect(term.regime).toBe("RECONDUCTION");
    expect(term.currentTermEnd?.toISOString().slice(0, 10)).toBe("2026-01-01");
    expect(term.shortLabel).toBe("Reconduction estimée");
    expect(term.detail).toContain("terme estimé au 01/01/2026");
    expect(term.detail).toContain(NOTE);
    expect(term.detail).not.toMatch(/reconduit tacitement/);
  });

  it("colocation : libellé inchangé (« Reconduit tacitement »)", () => {
    const term = getLeaseTermStatus({
      leaseType: "COLOCATION", status: "EN_COURS", startDate: utc("2024-01-01"), endDate: utc("2025-01-01"),
      durationMonths: 12, exitDate: null, naturalPersonLessor: true, isFurnished: true,
    }, utc("2025-06-01"));
    expect(term.shortLabel).toBe("Reconduit tacitement");
  });

  const base = { leaseType: "SOUS_LOCATION" as const, baseRentHT: 800, depositAmount: 800, landlordNaturalPerson: true };

  it("meublée de moins d'un an : avertissement d'estimation, jamais un minimum légal", () => {
    const r = getLeaseLegalIssues({ ...base, durationMonths: 9, isFurnished: true });
    expect(r.errors).toEqual([]);
    const w = r.warnings.find((x) => x.startsWith("Sous-location d'un logement meublé"))!;
    expect(w).toBe(`Sous-location d'un logement meublé : durée inférieure à un an, durée de référence des meublés (art. 25-7) — ${NOTE}.`);
    expect(w).not.toMatch(/minimum|minimale|attendue|obligatoire/i);
  });

  it("vide de moins de 3 ans (bailleur personne physique) : avertissement d'estimation", () => {
    const r = getLeaseLegalIssues({ ...base, durationMonths: 24, isFurnished: false });
    expect(r.errors).toEqual([]);
    const w = r.warnings.find((x) => x.startsWith("Sous-location d'un logement vide"))!;
    expect(w).toBe(`Sous-location d'un logement vide : durée inférieure à 3 ans, durée de référence des logements vides (art. 10) — ${NOTE}.`);
    expect(w).not.toMatch(/minimum|minimale|attendue|obligatoire/i);
  });

  it("vide, bailleur inconnu : référence de 6 ans, en estimation", () => {
    const r = getLeaseLegalIssues({ ...base, landlordNaturalPerson: undefined, durationMonths: 48, isFurnished: false });
    expect(r.warnings.some((x) => x.includes("durée inférieure à 6 ans") && x.includes(NOTE))).toBe(true);
  });
});
