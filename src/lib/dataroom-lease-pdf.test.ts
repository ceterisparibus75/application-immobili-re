// @vitest-environment node
import { PDFDocument } from "pdf-lib";
import { it, expect } from "vitest";
import { leaseInventoryPdf } from "./dataroom-lease-pdf";
it("pagine l’état locatif au-delà de vingt baux", async () => {
  const row = {
    building: "Résidence de l’Étoile",
    lot: "2",
    lease: "B-1",
    start: "2025-01-01",
    end: "2028-01-01",
    rent: 1234.56,
    frequency: "MENSUEL" as const,
    multiple: true,
  };
  const pdf = await PDFDocument.load(await leaseInventoryPdf(Array(21).fill(row), new Date()));
  expect(pdf.getPageCount()).toBe(2);
});
