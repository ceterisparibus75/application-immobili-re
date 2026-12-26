import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Diligence } from "./dataroom-diligence";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/components/ui/confirm-dialog", () => ({ useConfirm: () => vi.fn() }));
vi.mock("@/actions/dataroom-diligence", () => ({
  getDiligence: async () => ({
    date: "2026-01-02",
    template: "Vente",
    matched: 1,
    compared: 1,
    checks: [
      { section: "Actes", label: "Titre", source: "confidentiel.pdf" },
      { section: "Technique", label: "DPE", source: null, expired: true },
      { section: "Baux", label: "Avenant", source: null, expired: false },
    ],
    pieces: [{ id: "p", name: "interne.pdf", version: 1, findings: ["Donnée interne"] }],
  }),
}));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it("ne copie que les exigences manquantes ou échues, sans les pièces ni les notes internes", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  render(<Diligence societyId="soc" dataroomId="dossier" />);
  fireEvent.click(screen.getByText("Complétude et rapport de due diligence"));
  fireEvent.click(screen.getByText("Contrôler le dossier"));
  fireEvent.click(await screen.findByLabelText(/Pièces à obtenir/));
  expect(screen.queryByText(/confidentiel.pdf/)).toBeNull();
  fireEvent.click(screen.getByText("Copier la liste des pièces à demander"));
  await screen.findByText(/Liste copiée/);
  expect(writeText).toHaveBeenCalledWith("• Technique · DPE (version à jour)\n• Baux · Avenant");
});
