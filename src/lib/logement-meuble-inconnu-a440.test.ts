// Décision du 16/12/2026 : colocation ou sous-location dont la case « Logement
// meublé » n'est pas renseignée (isFurnished null) → « ancienne règle +
// avertissement » : terme et durée minimale calculés comme avant le 16/12/2026
// (reconduction pour la durée du bail, au moins un an), sans reconduction forcée à
// un an ni alertes en masse ; « Logement meublé non renseigné : terme à vérifier »
// sur la fiche du bail et dans l'alerte d'échéance, avec un lien vers la case.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { getLeaseTermStatus, type LeaseTermInput } from "./lease-term";
import { formatLeaseRenewalAlert, getLeaseRenewalAlert, leaseRenewalAlertLink } from "./lease-renewal-alert";
import { IS_FURNISHED_MISSING_WARNING, isFurnishedFillHref, isFurnishedMissing } from "./lease-furnished";
import { getLeaseLegalIssues } from "@/validations/lease-legal";

const utc = (s: string) => new Date(`${s}T00:00:00.000Z`);
const WARNING = "Logement meublé non renseigné : terme à vérifier";

function coloc(overrides: Partial<LeaseTermInput> = {}): LeaseTermInput {
  return {
    leaseType: "COLOCATION",
    status: "EN_COURS",
    startDate: utc("2021-01-01"),
    endDate: utc("2024-01-01"),
    durationMonths: 36,
    exitDate: null,
    naturalPersonLessor: true,
    isFurnished: null,
    ...overrides,
  };
}

describe("case « Logement meublé » inconnue : ancienne règle", () => {
  it("mention exacte demandée par l'étude", () => {
    expect(IS_FURNISHED_MISSING_WARNING).toBe(WARNING);
    expect(isFurnishedMissing("COLOCATION", null)).toBe(true);
    expect(isFurnishedMissing("SOUS_LOCATION", undefined)).toBe(true);
    expect(isFurnishedMissing("COLOCATION", false)).toBe(false);
    expect(isFurnishedMissing("HABITATION", null)).toBe(false);
    expect(isFurnishedFillHref("bail-1")).toBe("/baux/bail-1/modifier");
  });

  it("colocation de 3 ans échue le 01/01/2024 : reconduite pour 3 ans (01/01/2027), pas pour un an", () => {
    for (const leaseType of ["COLOCATION", "SOUS_LOCATION"]) {
      const r = getLeaseTermStatus(coloc({ leaseType }), utc("2025-06-01"));
      expect(r.regime).toBe("RECONDUCTION");
      expect(r.currentTermEnd).toEqual(utc("2027-01-01"));
      expect(r.renewals).toBe(1);
    }
  });

  it("colocation de 6 mois : reconduite pour un an au moins, comme avant", () => {
    const r = getLeaseTermStatus(
      coloc({ startDate: utc("2024-07-01"), endDate: utc("2025-01-01"), durationMonths: 6 }),
      utc("2025-06-01"),
    );
    expect(r.currentTermEnd).toEqual(utc("2026-01-01"));
  });

  it("pas d'alertes en masse : aucune alerte d'échéance au 01/06/2025 pour le terme du 01/01/2027", () => {
    expect(getLeaseRenewalAlert(coloc(), utc("2025-06-01"))).toBeNull();
  });

  it("contrôles légaux antérieurs, rien de bloqué, mention « terme à vérifier »", () => {
    const r = getLeaseLegalIssues({
      leaseType: "COLOCATION", baseRentHT: 800, depositAmount: 800, durationMonths: 12, landlordNaturalPerson: true, isFurnished: null,
    });
    expect(r.errors).toEqual([]);
    expect(r.warnings.some((w) => w.includes(WARNING))).toBe(true);
  });
});

describe("alerte d'échéance d'une colocation sans case « Logement meublé »", () => {
  const ctx = { tenantName: "Jean Dupont", lotLabel: "lot A1, Les Lilas" };
  const now = utc("2026-06-15");

  it("porte la mention et mène à la case", () => {
    const alert = getLeaseRenewalAlert(coloc(), now);
    expect(alert).not.toBeNull();
    expect(alert!.termEnd).toEqual(utc("2027-01-01"));
    expect(alert!.furnishedMissing).toBe(true);
    expect(formatLeaseRenewalAlert(alert!, ctx, now).message).toContain(`${WARNING}.`);
    expect(leaseRenewalAlertLink(alert!, "bail-1")).toBe("/baux/bail-1/modifier");
  });

  it("case renseignée : ni mention ni lien vers la case", () => {
    const alert = getLeaseRenewalAlert(coloc({ isFurnished: true, endDate: utc("2026-12-01") }), utc("2026-10-15"));
    expect(alert).not.toBeNull();
    expect(alert!.furnishedMissing).toBe(false);
    expect(formatLeaseRenewalAlert(alert!, ctx, utc("2026-10-15")).message).not.toContain("non renseigné");
    expect(leaseRenewalAlertLink(alert!, "bail-1")).toBe("/baux/bail-1");
  });

  it("le passage planifié utilise ce lien", () => {
    const src = readFileSync(join(process.cwd(), "src/app/api/cron/lease-alerts/route.ts"), "utf8");
    expect(src).toContain("link: leaseRenewalAlertLink(alert, lease.id)");
  });
});

describe("fiche du bail", () => {
  it("bandeau affiché quel que soit le régime du terme, avec le lien vers la case", () => {
    const src = readFileSync(join(process.cwd(), "src/app/(app)/baux/[id]/page.tsx"), "utf8");
    expect(src).toContain("{term.isRunning && isFurnishedMissing(lease.leaseType, lease.isFurnished) && (");
    expect(src).toContain("href={isFurnishedFillHref(lease.id)}");
    expect(src).not.toContain('term.regime !== "RECONDUCTION" && (');
  });
});
