// Décision du 16/12/2026 (relecture adverse A440) : colocation et sous-location
// suivent la règle du meublé ou du vide selon la case « Logement meublé » du bail
// (`Lease.isFurnished`). Inconnue (baux existants) : ancienne règle et avertissement
// « terme à vérifier » (décision du 16/12/2026, voir logement-meuble-inconnu-a440.test.ts).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { getLeaseTermStatus, tacitRenewalPeriodMonths } from "./lease-term";
import { leaseAsksFurnished, normalizeIsFurnished } from "./lease-furnished";
import { dpeFreezeStartDate } from "./rent-revision-proposal";
import { getLeaseLegalIssues } from "@/validations/lease-legal";

const utc = (s: string) => new Date(`${s}T00:00:00.000Z`);
const local = (y: number, m: number, day: number) => new Date(y, m - 1, day);

describe("reconduction tacite d'une colocation ou d'une sous-location", () => {
  it("meublé 1 an ; vide 3 ou 6 ans selon le bailleur ; inconnu : durée du bail, au moins un an", () => {
    for (const type of ["COLOCATION", "SOUS_LOCATION"]) {
      expect(tacitRenewalPeriodMonths(type, 36, true, true)).toBe(12);
      expect(tacitRenewalPeriodMonths(type, 12, true, false)).toBe(36);
      expect(tacitRenewalPeriodMonths(type, 12, false, false)).toBe(72);
      expect(tacitRenewalPeriodMonths(type, 36, false, null)).toBe(36);
      expect(tacitRenewalPeriodMonths(type, 6, false, null)).toBe(12);
    }
  });

  it("colocation vide d'une SCI : reconduite pour 6 ans", () => {
    const r = getLeaseTermStatus(
      { leaseType: "COLOCATION", status: "EN_COURS", startDate: utc("2020-01-01"), endDate: utc("2023-01-01"),
        durationMonths: 36, exitDate: null, naturalPersonLessor: false, isFurnished: false },
      utc("2025-06-01"),
    );
    expect(r.currentTermEnd).toEqual(utc("2029-01-01"));
    expect(r.detail).not.toContain("non renseigné");
  });

  it("case non renseignée : ancienne règle (durée du bail), sans reconduction forcée à un an", () => {
    const r = getLeaseTermStatus(
      { leaseType: "COLOCATION", status: "EN_COURS", startDate: utc("2020-01-01"), endDate: utc("2023-01-01"),
        durationMonths: 36, exitDate: null, naturalPersonLessor: true, isFurnished: null },
      utc("2025-06-01"),
    );
    expect(r.currentTermEnd).toEqual(utc("2026-01-01"));
    expect(r.renewals).toBe(1);
  });
});

describe("gel DPE d'une colocation", () => {
  const coloc = {
    regime: "LOI_1989" as const, leaseType: "COLOCATION", dpeClass: "G", postalCode: "75011",
    startDate: local(2018, 1, 1), endDate: local(2021, 1, 1), durationMonths: 36, naturalPersonLessor: true,
  };

  it("vide : reconduite pour 3 ans le 01/01/2021 puis le 01/01/2024 → gel au 01/01/2024", () => {
    expect(dpeFreezeStartDate({ ...coloc, isFurnished: false })).toEqual(local(2024, 1, 1));
  });

  it("meublée : reconduite chaque année → gel au 01/01/2023", () => {
    expect(dpeFreezeStartDate({ ...coloc, isFurnished: true })).toEqual(local(2023, 1, 1));
  });

  it("non renseignée : ancienne règle (reconduite pour sa durée, 3 ans) → gel au 01/01/2024", () => {
    expect(dpeFreezeStartDate({ ...coloc, isFurnished: null })).toEqual(local(2024, 1, 1));
  });
});

describe("contrôles légaux d'une colocation ou d'une sous-location", () => {
  const coloc = { leaseType: "COLOCATION" as const, baseRentHT: 800, depositAmount: 800, durationMonths: 12, landlordNaturalPerson: true };

  it("vide : durée minimale de 3 ans, avec l'indication de la case à cocher", () => {
    const r = getLeaseLegalIssues({ ...coloc, isFurnished: false });
    expect(r.errorCodes).toEqual(["DURATION_MIN"]);
    expect(r.errors[0]).toContain("3 ans");
    expect(r.errors[0]).toContain("« Logement meublé »");
    expect(getLeaseLegalIssues({ ...coloc, durationMonths: 36, isFurnished: false }).errors).toEqual([]);
    expect(getLeaseLegalIssues({ ...coloc, durationMonths: 36, isFurnished: false, landlordNaturalPerson: false }).errors[0]).toContain("6 ans");
  });

  it("meublée : un an suffit, aucun avertissement", () => {
    const r = getLeaseLegalIssues({ ...coloc, isFurnished: true });
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
  });

  it("dépôt de garantie : 1 mois en vide (art. 22), 2 mois en meublé (art. 25-6)", () => {
    expect(getLeaseLegalIssues({ ...coloc, durationMonths: 36, depositAmount: 1200, isFurnished: false }).errors[0]).toContain("art. 22");
    expect(getLeaseLegalIssues({ ...coloc, depositAmount: 1600, isFurnished: true }).errors).toEqual([]);
    expect(getLeaseLegalIssues({ ...coloc, depositAmount: 2000, isFurnished: true }).errors[0]).toContain("art. 25-6");
  });

  it("non renseignée : règle antérieure (rien de bloqué à tort) et « terme à vérifier »", () => {
    const r = getLeaseLegalIssues({ ...coloc, isFurnished: null });
    expect(r.errors).toEqual([]);
    expect(r.warnings.some((w) => w.includes("Logement meublé non renseigné : terme à vérifier"))).toBe(true);
  });

  it("sous-location : même répartition, en avertissement", () => {
    const sub = { ...coloc, leaseType: "SOUS_LOCATION" as const };
    expect(getLeaseLegalIssues({ ...sub, isFurnished: false }).errors).toEqual([]);
    expect(getLeaseLegalIssues({ ...sub, isFurnished: false }).warnings[0]).toContain("3 ans");
    expect(getLeaseLegalIssues({ ...sub, isFurnished: true }).warnings).toEqual([]);
    expect(getLeaseLegalIssues({ ...sub, isFurnished: null }).warnings[0]).toContain("Logement meublé");
  });
});

describe("case « Logement meublé »", () => {
  it("demandée seulement en colocation et sous-location ; null enregistré sinon", () => {
    expect(leaseAsksFurnished("COLOCATION")).toBe(true);
    expect(leaseAsksFurnished("SOUS_LOCATION")).toBe(true);
    expect(leaseAsksFurnished("HABITATION")).toBe(false);
    expect(normalizeIsFurnished("HABITATION", true)).toBeNull();
    expect(normalizeIsFurnished("COLOCATION", false)).toBe(false);
    expect(normalizeIsFurnished("COLOCATION", undefined)).toBeNull();
  });

  it("colonne ajoutée par la migration réservée et le script, sans valeur posée", () => {
    const root = process.cwd();
    for (const path of [
      "prisma/migrations/20261216340000_bailleur_personne_physique/migration.sql",
      "scripts/20261216_bailleur_personne_physique.sql",
    ]) {
      const sql = readFileSync(join(root, path), "utf8");
      expect(sql).toMatch(/attname = 'isFurnished'/);
      expect(sql).toContain(`ALTER TABLE "Lease" ADD COLUMN "isFurnished" BOOLEAN'`);
    }
    const script = readFileSync(join(root, "scripts/20261216_bailleur_personne_physique.sql"), "utf8");
    expect(script).toMatch(/"isFurnished" IS NULL/);
  });
});
