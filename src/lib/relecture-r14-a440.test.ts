// Relecture adverse R14 (17/12/2026) : TVA d'une sous-location déclarée vide et
// bandeau « terme à vérifier » réservé aux baux en cours. La déduplication des
// alertes d'échéance est testée dans src/app/api/cron/lease-alerts/route.test.ts
// et src/lib/notifications-internal.test.ts.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { getLeaseLegalIssues } from "@/validations/lease-legal";

describe("TVA d'une sous-location", () => {
  const sub = {
    leaseType: "SOUS_LOCATION" as const, baseRentHT: 800, depositAmount: 800, durationMonths: 36,
    landlordNaturalPerson: true, vatApplicable: true,
  };

  it("déclarée vide : refusée comme une habitation nue, comme la colocation vide", () => {
    const r = getLeaseLegalIssues({ ...sub, isFurnished: false });
    expect(r.errorCodes).toContain("VAT");
    const coloc = getLeaseLegalIssues({ ...sub, leaseType: "COLOCATION", isFurnished: false });
    expect(r.errors.find((e) => e.includes("TVA"))).toBe(coloc.errors.find((e) => e.includes("TVA")));
  });

  it("meublée ou non renseignée : pas de refus", () => {
    expect(getLeaseLegalIssues({ ...sub, isFurnished: true }).errorCodes).not.toContain("VAT");
    expect(getLeaseLegalIssues({ ...sub, isFurnished: null }).errorCodes).not.toContain("VAT");
  });
});

describe("bandeau « Logement meublé non renseigné : terme à vérifier »", () => {
  it("affiché seulement pour un bail en cours (rien sur un bail résilié ou terminé)", () => {
    const src = readFileSync(join(process.cwd(), "src/app/(app)/baux/[id]/page.tsx"), "utf8");
    expect(src).toContain("{term.isRunning && isFurnishedMissing(lease.leaseType, lease.isFurnished) && (");
  });
});
