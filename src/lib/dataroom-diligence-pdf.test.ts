// @vitest-environment node
import { PDFDocument } from "pdf-lib";
import { expect, it } from "vitest";
import { diligencePdf } from "./dataroom-diligence-pdf";
import { readPdfPages } from "./document-fulltext";

it("pagine un dossier long et conserve la dernière observation sans les identifiants internes", async () => {
  const bytes = await diligencePdf({
    name: "Vente de la résidence d’été 🌳",
    template: "Vente",
    date: "2026-01-15T10:00:00Z",
    leases: false,
    indexation: null,
    property: false,
    checks: [],
    matched: 0,
    compared: 0,
    pieces: Array.from({ length: 35 }, (_, i) => ({
      id: "id-interne-" + i,
      name: "Acte-" + i + ".pdf",
      version: 2,
      findings: [i === 34 ? "Observation finale" : "Contrôler la pièce jointe"],
      proposal: null,
      rollRows: 0,
      rollCompared: 0,
    })),
  });
  const doc = await PDFDocument.load(bytes);
  expect(doc.getPageCount()).toBeGreaterThan(1);
  const text = (await readPdfPages(Buffer.from(bytes), 18000)).join(" ");
  expect(text).toContain("Observation finale");
  expect(text).toContain("Acte-34.pdf");
  expect(text).not.toContain("id-interne");
}, 25000);

it("lit les états MyGestia indexés sur plusieurs pages sans conserver le libellé de l’immeuble", async () => {
  const { leaseInventoryPdf } = await import("./dataroom-lease-pdf");
  const { indexedRentRoll } = await import("./dataroom-diligence");
  const { readPdfText } = await import("./document-fulltext");
  const row = {
    building: "Résidence confidentielle",
    lot: "2",
    lease: "BAIL-2026-0012",
    start: "2025-01-01",
    end: "2028-01-01",
    rent: 1234.56,
    frequency: "TRIMESTRIEL" as const,
    multiple: true,
  };
  const bytes = await leaseInventoryPdf(Array(21).fill(row), new Date("2026-03-31T22:00:00Z"));
  const text = await readPdfText(Buffer.from(bytes), { timeoutMs: 18000 });
  const result = indexedRentRoll(text);
  expect(result).toHaveLength(21);
  expect(result[20]).toMatchObject({ at: "2026-04-01", ref: row.lease, values: { loyerannuelht: 4938.24 } });
  expect(JSON.stringify(result)).not.toContain("confidentielle");
}, 25000);
