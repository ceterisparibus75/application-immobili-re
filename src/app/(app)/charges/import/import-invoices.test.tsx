import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { analyzeChargePdf } from "@/lib/analyze-charge-pdf";
import { importChargeInvoice } from "@/actions/charge-import";
import { ImportInvoices } from "./import-invoices";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/analyze-charge-pdf", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/analyze-charge-pdf")>(),
  analyzeChargePdf: vi.fn(), stageChargeOriginal: vi.fn().mockResolvedValue({ fileName: "1.pdf", storagePath: "temp" }),
}));
vi.mock("@/actions/charge-import", () => ({ importChargeInvoice: vi.fn() }));

it("continue après un échec de lecture et ne crée que les factures vérifiées", async () => {
  const buildingId = "clh3x2z4k0000qh8g7z1y2v3t";
  const categoryId = "clh3x2z4k0001qh8g7z1y2v3u";
  const invoice = { date: "2026-04-04", periodStart: "2026-04-01", periodEnd: "2026-04-30",
    supplierName: "Service", amount: 25, lines: [{ description: "Eau froide", amount: 25, categoryHint: "EAU" }] };
  vi.mocked(analyzeChargePdf).mockResolvedValueOnce(invoice).mockRejectedValueOnce(Error("PDF illisible")).mockResolvedValueOnce(invoice);
  vi.mocked(importChargeInvoice).mockResolvedValue({ created: 1, documentId: "ged1" });
  render(<ImportInvoices societyId="soc" initialBuilding={buildingId} buildings={[{ id: buildingId, name: "Paris" }]}
    categories={[{ id: categoryId, name: "Eau", buildingId, rate: 1, method: "SURFACE" }]} />);
  const files = [1, 2, 3, 1].map(n => Object.assign(new File([], n + ".pdf", { type: "application/pdf" }), {
    // WebCrypto Node 20 attend un ArrayBuffer de son propre contexte, hors jsdom.
    arrayBuffer: async () => Buffer.alloc(1, n).buffer,
  }));
  fireEvent.change(screen.getByLabelText(/Choisir une ou plusieurs/), { target: { files } });
  await screen.findByText(/PDF déjà sélectionné/);
  expect(screen.getByText(/PDF illisible/)).toBeInTheDocument();
  expect(analyzeChargePdf).toHaveBeenCalledTimes(3);
  expect(importChargeInvoice).not.toHaveBeenCalled();
  const checks = screen.getAllByLabelText(/J’ai vérifié la facture/);
  expect(checks).toHaveLength(2);
  fireEvent.click(checks[0]);
  fireEvent.click(screen.getByText(/Importer la sélection/));
  await waitFor(() => expect(importChargeInvoice).toHaveBeenCalledOnce());
  expect(vi.mocked(importChargeInvoice).mock.calls[0][1].lines[0].categoryId).toBe(categoryId);
  expect(await screen.findByText(/Importée · 1/)).toBeInTheDocument();
});

it("permet de retirer un PDF déposé avant toute lecture IA", async () => {
  vi.clearAllMocks();
  render(<ImportInvoices societyId="soc" initialBuilding="" buildings={[]} categories={[]} />);
  fireEvent.drop(screen.getByText(/Déposez ici/), { dataTransfer: {
    files: [new File(["a"], "test.pdf", { type: "application/pdf" })], items: [],
  } });
  fireEvent.click(await screen.findByText("Retirer"));
  expect(screen.getByText(/Lancer la lecture IA/)).toBeDisabled();
  expect(analyzeChargePdf).not.toHaveBeenCalled();
});
