// Relecture adverse R15 (17/12/2026).
// 1. Colocation meublée : congé du bailleur, préavis du locataire et base légale du
//    meublé (art. 25-8 de la loi n° 89-462 du 6 juillet 1989, titre Ier bis, champ
//    défini à l'art. 25-3) et non ceux du logement vide (art. 15 I). Case non
//    renseignée : ancienne règle (logement vide) + avertissement (décision du
//    16/12/2026). Sous-location : « Selon le contrat » (décision du 17/12/2026,
//    art. 8 : les autres dispositions de la loi ne s'appliquent pas au contrat de
//    sous-location), meublée ou vide.
// 2. Bandeau « terme à vérifier » de la fiche du bail : fonction pure
//    `showFurnishedMissingBanner`.
// La nouvelle alerte quand l'échéance change (décision du 17/12/2026) est testée dans
// src/app/api/cron/lease-alerts/route.test.ts et src/lib/notifications-internal.test.ts.
import { describe, expect, it } from "vitest";
import { canReduceNotice, computeNotice, getNoticeRule, SUBLEASE_NOTICE_BASIS } from "./lease-exit";
import { getLeaseRenewalAlert, formatLeaseRenewalAlert } from "./lease-renewal-alert";
import { IS_FURNISHED_MISSING_WARNING, showFurnishedMissingBanner } from "./lease-furnished";
import { getLeaseTermStatus, type LeaseTermInput } from "./lease-term";

const utc = (s: string) => new Date(`${s}T00:00:00.000Z`);

describe("préavis d'une colocation meublée (art. 25-8)", () => {
  for (const leaseType of ["COLOCATION"]) {
    it(`${leaseType} meublée : bailleur 3 mois, locataire 1 mois, sans préavis réduit de l'art. 15`, () => {
      const landlord = getNoticeRule(leaseType, "BAILLEUR", false, true);
      const tenant = getNoticeRule(leaseType, "LOCATAIRE", false, true);
      expect(landlord.months).toBe(3);
      expect(tenant.months).toBe(1);
      expect(landlord.basis).toBe("art. 25-8 de la loi du 6 juillet 1989");
      expect(tenant.basis).toBe("art. 25-8 de la loi du 6 juillet 1989");
      expect(canReduceNotice(leaseType, "LOCATAIRE", true)).toBe(false);
      // Préavis réduit demandé : sans effet en meublé (1 mois de toute façon).
      expect(getNoticeRule(leaseType, "LOCATAIRE", true, true).note).toBeNull();
    });

    it(`${leaseType} vide : art. 15 I (bailleur 6 mois, locataire 3 mois, réduit à 1 mois)`, () => {
      expect(getNoticeRule(leaseType, "BAILLEUR", false, false).months).toBe(6);
      expect(getNoticeRule(leaseType, "LOCATAIRE", false, false).months).toBe(3);
      expect(getNoticeRule(leaseType, "LOCATAIRE", false, false).basis).toBe("art. 15 I de la loi du 6 juillet 1989");
      expect(canReduceNotice(leaseType, "LOCATAIRE", false)).toBe(true);
    });

    it(`${leaseType} sans case renseignée : ancienne règle (logement vide)`, () => {
      expect(getNoticeRule(leaseType, "BAILLEUR", false, null).months).toBe(6);
      expect(getNoticeRule(leaseType, "LOCATAIRE").months).toBe(3);
      expect(canReduceNotice(leaseType, "LOCATAIRE", null)).toBe(true);
    });
  }

  it("le type MEUBLE n'est pas affecté par la case (demandée pour la colocation et la sous-location)", () => {
    expect(getNoticeRule("MEUBLE", "BAILLEUR", false, null).months).toBe(3);
    expect(getNoticeRule("HABITATION", "BAILLEUR", false, true).months).toBe(6);
  });
});

describe("sous-location : délais prévus au contrat (art. 8, décision du 17/12/2026)", () => {
  const common = { leaseType: "SOUS_LOCATION", leaseStartDate: utc("2026-01-01"), currentTermEnd: utc("2027-01-01") };

  it("aucun délai légal, ni préavis réduit ni congé motivé, quelle que soit la case « meublé »", () => {
    expect(SUBLEASE_NOTICE_BASIS).toBe("délais prévus au contrat de sous-location (art. 8 de la loi du 6 juillet 1989)");
    for (const isFurnished of [true, false, null]) {
      for (const party of ["BAILLEUR", "LOCATAIRE"] as const) {
        const rule = getNoticeRule("SOUS_LOCATION", party, true, isFurnished);
        expect(rule.contractual).toBe(true);
        expect(rule.months).toBe(0);
        expect(rule.basis).toBe(SUBLEASE_NOTICE_BASIS);
        expect(rule.forTerm).toBe(false);
        expect(rule.note).not.toMatch(/motiv|réduit/i);
      }
      expect(canReduceNotice("SOUS_LOCATION", "LOCATAIRE", isFurnished)).toBe(false);
    }
  });

  it("congé : ni préavis ni date de sortie calculés, pas d'avertissement « terme à vérifier » sur le préavis", () => {
    for (const isFurnished of [true, false, null]) {
      const r = computeNotice({ ...common, givenBy: "LOCATAIRE", noticeDate: utc("2026-03-10"), isFurnished, reducedNotice: true });
      expect(r.noticeEndDate).toBeNull();
      expect(r.exitDate).toBeNull();
      expect(r.warnings).toEqual([]);
    }
  });

  it("alerte d'échéance de prudence : 6 mois, base « délais prévus au contrat de sous-location (art. 8…) », meublée ou vide", () => {
    for (const isFurnished of [true, false]) {
      const lease: LeaseTermInput = {
        leaseType: "SOUS_LOCATION", status: "EN_COURS", startDate: utc("2026-01-01"), endDate: utc("2027-07-01"),
        durationMonths: 18, exitDate: null, naturalPersonLessor: true, isFurnished,
      };
      expect(getLeaseRenewalAlert(lease, utc("2026-11-30"))).toBeNull();
      const alert = getLeaseRenewalAlert(lease, utc("2026-12-01"))!;
      expect(alert.landlordNoticeMonths).toBe(6);
      expect(alert.tenantNoticeMonths).toBe(6);
      expect(alert.landlordDeadline).toEqual(utc("2027-01-01"));
      // Relecture R16 : base précédée de « délai de prudence » (message complet : relecture-r16-a440.test.ts).
      expect(alert.basis).toBe(`délai de prudence ; ${SUBLEASE_NOTICE_BASIS}`);
      expect(formatLeaseRenewalAlert(alert, { tenantName: "Jean Dupont", lotLabel: "lot A1" }, utc("2026-12-01")).message)
        .toContain("Base : délai de prudence ; délais prévus au contrat de sous-location (art. 8 de la loi du 6 juillet 1989).");
    }
  });
});

describe("sortie du locataire d'une colocation meublée", () => {
  const common = { leaseType: "COLOCATION", leaseStartDate: utc("2026-01-01"), currentTermEnd: utc("2027-01-01") };

  it("congé du locataire : sortie un mois après la réception", () => {
    const r = computeNotice({ ...common, givenBy: "LOCATAIRE", noticeDate: utc("2026-03-10"), isFurnished: true });
    expect(r.exitDate).toEqual(utc("2026-04-10"));
    expect(r.rule.basis).toContain("25-8");
    expect(r.warnings).toEqual([]);
  });

  it("congé du bailleur reçu 4 mois avant le terme : valable en meublé (3 mois), pas en vide (6 mois)", () => {
    const meuble = computeNotice({ ...common, givenBy: "BAILLEUR", noticeDate: utc("2026-09-01"), isFurnished: true });
    expect(meuble.exitDate).toEqual(utc("2027-01-01"));
    expect(meuble.warnings).toEqual([]);
    const vide = computeNotice({ ...common, givenBy: "BAILLEUR", noticeDate: utc("2026-09-01"), isFurnished: false });
    expect(vide.warnings.some((w) => w.includes("moins de 6 mois"))).toBe(true);
  });

  it("case non renseignée : ancienne règle et avertissement « terme à vérifier »", () => {
    const r = computeNotice({ ...common, givenBy: "LOCATAIRE", noticeDate: utc("2026-03-10"), isFurnished: null });
    expect(r.exitDate).toEqual(utc("2026-06-10"));
    expect(r.warnings.some((w) => w.startsWith(IS_FURNISHED_MISSING_WARNING))).toBe(true);
    expect(r.warnings.some((w) => w.includes("25-8"))).toBe(true);
  });

  it("préavis réduit demandé sur une colocation meublée : ignoré (1 mois de l'art. 25-8)", () => {
    const r = computeNotice({ ...common, givenBy: "LOCATAIRE", noticeDate: utc("2026-03-10"), isFurnished: true, reducedNotice: true });
    expect(r.rule.months).toBe(1);
    expect(r.rule.note).toBeNull();
  });
});

describe("alerte d'échéance d'une colocation meublée", () => {
  const coloc: LeaseTermInput = {
    leaseType: "COLOCATION",
    status: "EN_COURS",
    startDate: utc("2026-01-01"),
    endDate: utc("2027-01-01"),
    durationMonths: 12,
    exitDate: null,
    naturalPersonLessor: true,
    isFurnished: true,
  };
  const ctx = { tenantName: "Jean Dupont", lotLabel: "lot A1, Les Lilas" };

  it("fenêtre à terme − 4 mois (3 mois de congé du bailleur + 1 mois de marge), base art. 25-8", () => {
    expect(getLeaseRenewalAlert(coloc, utc("2026-08-31"))).toBeNull();
    const alert = getLeaseRenewalAlert(coloc, utc("2026-09-01"))!;
    expect(alert).not.toBeNull();
    expect(alert.landlordNoticeMonths).toBe(3);
    expect(alert.tenantNoticeMonths).toBe(1);
    expect(alert.landlordDeadline).toEqual(utc("2026-10-01"));
    expect(alert.basis).toBe("art. 25-8 de la loi du 6 juillet 1989");
    const { message } = formatLeaseRenewalAlert(alert, ctx, utc("2026-09-01"));
    expect(message).toContain("Congé du bailleur : 3 mois avant le terme");
    expect(message).toContain("Préavis du locataire : 1 mois.");
    expect(message).not.toContain("art. 15");
  });

  it("colocation vide : art. 15 I (6 mois, 3 mois)", () => {
    const alert = getLeaseRenewalAlert({ ...coloc, isFurnished: false, durationMonths: 36, endDate: utc("2027-06-01") }, utc("2026-11-15"))!;
    expect(alert.landlordNoticeMonths).toBe(6);
    expect(alert.tenantNoticeMonths).toBe(3);
    expect(alert.basis).toBe("art. 15 I de la loi du 6 juillet 1989");
  });

  it("case non renseignée : délais du logement vide et mention « terme à vérifier »", () => {
    const alert = getLeaseRenewalAlert({ ...coloc, isFurnished: null }, utc("2026-06-15"))!;
    expect(alert.landlordNoticeMonths).toBe(6);
    expect(alert.furnishedMissing).toBe(true);
  });
});

describe("bandeau « Logement meublé non renseigné : terme à vérifier » (fiche du bail)", () => {
  const now = utc("2026-12-17");
  const base: LeaseTermInput = {
    leaseType: "COLOCATION",
    status: "EN_COURS",
    startDate: utc("2025-01-01"),
    endDate: utc("2027-01-01"),
    durationMonths: 24,
    exitDate: null,
    naturalPersonLessor: true,
    isFurnished: null,
  };
  const show = (lease: LeaseTermInput) => showFurnishedMissingBanner(lease, getLeaseTermStatus(lease, now));

  it("bail en cours : affiché", () => {
    expect(show(base)).toBe(true);
  });

  it("sortie programmée dans le futur : affiché (le bail court encore)", () => {
    expect(show({ ...base, exitDate: utc("2027-03-01") })).toBe(true);
  });

  it("sortie passée : masqué", () => {
    expect(show({ ...base, exitDate: utc("2026-11-30") })).toBe(false);
  });

  it("bail résilié : masqué", () => {
    expect(show({ ...base, status: "RESILIE", exitDate: utc("2026-11-30") })).toBe(false);
    expect(show({ ...base, status: "RESILIE" })).toBe(false);
  });

  it("case renseignée ou type sans case : masqué", () => {
    expect(show({ ...base, isFurnished: true })).toBe(false);
    expect(show({ ...base, isFurnished: false })).toBe(false);
    expect(show({ ...base, leaseType: "HABITATION" })).toBe(false);
  });
});
