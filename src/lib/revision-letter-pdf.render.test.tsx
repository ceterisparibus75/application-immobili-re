import { describe, expect, it } from "vitest";
import { renderRevisionLetterPdf, revisionLetterFileName } from "./revision-letter-pdf";
import type { RevisionLetterData } from "./revision-letter";

const d = (y: number, m: number, day: number) => new Date(y, m - 1, day);

const data: RevisionLetterData = {
  letterDate: d(2026, 12, 8),
  society: { name: "SCI Atlas", addressLines: ["1 rue de Paris", "75001 Paris"], email: "c@a.fr", siret: "12345678901234" },
  tenant: { name: "Société Durand", addressLines: ["4 avenue Foch", "75016 Paris"] },
  propertyLabel: "Immeuble Foch — Lot B2",
  propertyAddress: "4 avenue Foch, 75016 Paris",
  regime: "REVISION_TRIENNALE",
  leaseStartDate: d(2020, 1, 1),
  indexType: "ILC",
  fixedRatePct: null,
  base: { value: 120.5, quarter: "T2 2023" },
  reference: { value: 131.2, quarter: "T2 2026" },
  previousRentHT: 2400,
  newRentHT: 2613.11,
  effectiveDate: d(2026, 12, 8),
  scheduledDate: d(2026, 1, 1),
  formula: "2400.00 × (131.2 [T2 2026] / 120.5) = 2613.11 [+8.88%]",
  lastFixationRentHT: 2400,
  isProposal: true,
};

describe("RevisionLetterPdf", () => {
  it("rend un PDF valide", async () => {
    const buffer = await renderRevisionLetterPdf(data);
    expect(buffer.subarray(0, 5).toString()).toBe("%PDF-");
    expect(buffer.length).toBeGreaterThan(1000);
  });

  it("rend un PDF avec le logo de la société", async () => {
    // PNG 1×1 transparent
    const logoDataUrl =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
    const withLogo = await renderRevisionLetterPdf({ ...data, society: { ...data.society, logoDataUrl } });
    const without = await renderRevisionLetterPdf(data);
    expect(withLogo.subarray(0, 5).toString()).toBe("%PDF-");
    expect(withLogo.toString("latin1")).toContain("/Subtype /Image");
    expect(without.toString("latin1")).not.toContain("/Subtype /Image");
  });

  it("nom de fichier stable", () => {
    expect(revisionLetterFileName(data)).toMatch(/^revision-loyer_2026-12-08_.*\.pdf$/);
  });
});
