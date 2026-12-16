// Décision du 16/12/2026 (relecture adverse A440) : reconduction tacite d'un
// bail d'habitation vide de 3 ans (bailleur personne physique ou défini à
// l'article 13) ou de 6 ans (bailleur personne morale), quelle que soit la
// durée initiale — art. 10 de la loi n° 89-462 du 6 juillet 1989. Meublé : 1 an ;
// étudiant et mobilité : pas de reconduction. Une seule fonction
// (`tacitRenewalPeriodMonths`) pour le terme du bail et le gel DPE ; même
// répartition pour la durée initiale minimale.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { getLeaseTermStatus, tacitRenewalPeriodMonths } from "./lease-term";
import { defaultNaturalPersonLessor, unfurnishedLeaseTermMonths } from "./lessor-type";
import { dpeFreezeStartDate, isDpeFreezeApplicable } from "./rent-revision-proposal";
import { getLeaseLegalIssues } from "@/validations/lease-legal";

const utc = (s: string) => new Date(`${s}T00:00:00.000Z`);
const local = (y: number, m: number, day: number) => new Date(y, m - 1, day);

describe("tacitRenewalPeriodMonths — fonction unique de reconduction (art. 10)", () => {
  it("bail vide : 3 ans pour un bailleur personne physique ou assimilé, 6 ans pour une personne morale", () => {
    for (const type of ["HABITATION", "ANAH", "MIXTE", "GLISSANT"]) {
      expect(tacitRenewalPeriodMonths(type, 36, true)).toBe(36);
      expect(tacitRenewalPeriodMonths(type, 36, false)).toBe(72);
    }
  });

  it("quelle que soit la durée initiale : bail de 6 ans d'une personne physique reconduit pour 3 ans", () => {
    expect(tacitRenewalPeriodMonths("HABITATION", 72, true)).toBe(36);
    expect(tacitRenewalPeriodMonths("HABITATION", 96, false)).toBe(72);
  });

  it("meublé 1 an ; étudiant et mobilité inchangés (pas de reconduction)", () => {
    expect(tacitRenewalPeriodMonths("MEUBLE", 12, true)).toBe(12);
    expect(tacitRenewalPeriodMonths("MEUBLE", 24, false)).toBe(12);
    expect(tacitRenewalPeriodMonths("ETUDIANT", 9, false)).toBeNull();
    expect(tacitRenewalPeriodMonths("MOBILITE", 10, true)).toBeNull();
  });
});

describe("getLeaseTermStatus — terme après reconduction selon le bailleur", () => {
  const sciLease = {
    leaseType: "HABITATION", status: "EN_COURS", startDate: utc("2020-01-01"), endDate: utc("2023-01-01"),
    durationMonths: 36, exitDate: null, isFurnished: null,
  };

  it("SCI non familiale : bail vide de 3 ans reconduit pour 6 ans (et non 3)", () => {
    const r = getLeaseTermStatus({ ...sciLease, naturalPersonLessor: false }, utc("2025-06-01"));
    expect(r.regime).toBe("RECONDUCTION");
    expect(r.currentTermEnd).toEqual(utc("2029-01-01"));
    expect(r.renewals).toBe(1);
    expect(r.detail).toContain("6 ans");
  });

  it("SCI familiale cochée : reconduction de 3 ans", () => {
    const r = getLeaseTermStatus({ ...sciLease, naturalPersonLessor: true }, utc("2025-06-01"));
    expect(r.currentTermEnd).toEqual(utc("2026-01-01"));
    expect(r.detail).toContain("3 ans");
  });

  it("personne physique : bail initial de 6 ans reconduit pour 3 ans", () => {
    const r = getLeaseTermStatus(
      { ...sciLease, startDate: utc("2020-01-01"), endDate: utc("2026-01-01"), durationMonths: 72, naturalPersonLessor: true },
      utc("2026-06-01"),
    );
    expect(r.currentTermEnd).toEqual(utc("2029-01-01"));
  });
});

describe("gel DPE — même règle de reconduction", () => {
  const base = { regime: "LOI_1989" as const, leaseType: "HABITATION", dpeClass: "F", postalCode: "75011" };
  const lease = { ...base, startDate: local(2018, 1, 1), endDate: local(2021, 1, 1), durationMonths: 36 };

  it("SCI non familiale : reconduit pour 6 ans le 01/01/2021 → gel seulement à la reconduction du 01/01/2027", () => {
    const input = { ...lease, naturalPersonLessor: false };
    expect(dpeFreezeStartDate(input)).toEqual(local(2027, 1, 1));
    expect(isDpeFreezeApplicable(input, local(2026, 12, 16))).toBe(false);
  });

  it("bailleur personne physique : reconduit le 01/01/2021 puis le 01/01/2024 → gel au 01/01/2024", () => {
    expect(dpeFreezeStartDate({ ...lease, naturalPersonLessor: true })).toEqual(local(2024, 1, 1));
  });

  it("qualité du bailleur inconnue : aucune devinette, seuil du 24/08/2022 (gel le plus large)", () => {
    expect(dpeFreezeStartDate(lease)).toEqual(local(2022, 8, 24));
    // Meublé : la durée ne dépend pas du bailleur, la reconduction reste calculée.
    expect(
      dpeFreezeStartDate({ ...base, leaseType: "MEUBLE", startDate: local(2021, 6, 1), endDate: local(2022, 6, 1), durationMonths: 12 }),
    ).toEqual(local(2023, 6, 1));
  });
});

describe("qualité du bailleur et durée initiale minimale", () => {
  it("valeur par défaut déduite de la forme juridique", () => {
    expect(defaultNaturalPersonLessor("PERSONNE_PHYSIQUE")).toBe(true);
    expect(defaultNaturalPersonLessor("EI")).toBe(true);
    for (const form of ["SCI", "SARL", "SAS", "EURL", "SASU", null, undefined]) {
      expect(defaultNaturalPersonLessor(form)).toBe(false);
    }
    expect(unfurnishedLeaseTermMonths(true)).toBe(36);
    expect(unfurnishedLeaseTermMonths(false)).toBe(72);
  });

  const lease = { leaseType: "HABITATION" as const, baseRentHT: 800, depositAmount: 800, durationMonths: 36 };

  it("case cochée : bail vide de 3 ans accepté, même pour une SCI (art. 13)", () => {
    const r = getLeaseLegalIssues({ ...lease, landlordLegalForm: "SCI", landlordNaturalPerson: true });
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
  });

  it("case décochée : bail vide de moins de 6 ans refusé, avec l'indication de la case à cocher", () => {
    const r = getLeaseLegalIssues({ ...lease, landlordLegalForm: "SCI", landlordNaturalPerson: false });
    expect(r.errorCodes).toEqual(["DURATION_MIN"]);
    expect(r.errors[0]).toContain("6 ans");
    expect(r.errors[0]).toContain("Bailleur personne physique ou assimilé");
    expect(getLeaseLegalIssues({ ...lease, durationMonths: 72, landlordNaturalPerson: false }).errors).toEqual([]);
  });
});

describe("migration 20261216340000_bailleur_personne_physique", () => {
  const root = process.cwd();

  it("idempotente : contrôle du catalogue, lock_timeout de 5 s puis RESET, sans CONCURRENTLY", () => {
    const migration = readFileSync(
      join(root, "prisma/migrations/20261216340000_bailleur_personne_physique/migration.sql"),
      "utf8",
    );
    const script = readFileSync(join(root, "scripts/20261216_bailleur_personne_physique.sql"), "utf8");
    for (const sql of [migration, script]) {
      expect(sql).toContain("SET lock_timeout = '5s';");
      expect(sql).toContain("RESET lock_timeout;");
      expect(sql).toMatch(/pg_attribute[\s\S]*naturalPersonLessor/);
      expect(sql).not.toMatch(/CONCURRENTLY/i);
      expect(sql).toContain(`"legalForm" IN (''PERSONNE_PHYSIQUE'', ''EI'')`);
    }
  });

  it("rejouable après échec : inscrite dans FAILED_CANDIDATES", () => {
    const safe = readFileSync(join(root, "scripts/prisma-migrate-safe.sh"), "utf8");
    expect(safe).toContain('"20261216340000_bailleur_personne_physique"');
  });
});
