// @vitest-environment jsdom
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { generateCsv } from "@/lib/export-csv";
import { ExportBaux } from "./export-baux";

const fx = vi.hoisted(() => ({ load: vi.fn(), save: vi.fn() }));
vi.mock("@/actions/lease", () => ({ exportLeaseList: fx.load }));
vi.mock("@/lib/export-csv", async (original) => ({
  ...await original<typeof import("@/lib/export-csv")>(), downloadCsv: fx.save,
}));
it("conserve les huit colonnes et ajoute quatre repères à la fin du CSV filtré", async () => {
  fx.load.mockResolvedValue({ rows: [{
    tenantName: "Alice Essai", building: "Atlas", lotNumber: "1 + 2", leaseType: "Habitation",
    status: "En cours", startDate: "01/01/2026", endDate: "", currentRentHT: 3000,
    leaseNumber: "BA-01", displayName: "Alice ; Basile", paymentFrequency: "TRIMESTRIEL", monthlyRentHT: 1000,
  }], truncated: false });
  render(<ExportBaux societyId="s" current={{ statut: "EN_COURS" }} />);
  fireEvent.click(screen.getByRole("button", { name: "Exporter CSV" }));
  await waitFor(() => expect(fx.save).toHaveBeenCalledOnce());
  expect(fx.load).toHaveBeenCalledWith("s", { statut: "EN_COURS" });
  const [rows, columns] = fx.save.mock.calls[0];
  const csv = generateCsv(rows, columns);
  expect(csv).toBe('Locataire;Immeuble;Lot;Type;Statut;Début;Fin;Loyer HT;N° de bail;Nom d’affichage;Rythme du loyer HT;Équivalent mensuel HT\r\nAlice Essai;Atlas;1 + 2;Habitation;En cours;01/01/2026;;3000.00;BA-01;"Alice ; Basile";trimestriel;1000.00');
});
