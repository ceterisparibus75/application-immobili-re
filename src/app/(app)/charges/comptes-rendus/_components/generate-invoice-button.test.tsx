import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const { generateInvoiceFromRegularization, toastSuccess, push } = vi.hoisted(() => ({
  generateInvoiceFromRegularization: vi.fn(),
  toastSuccess: vi.fn(),
  push: vi.fn(),
}));

vi.mock("@/actions/charge-regularization-invoice", () => ({ generateInvoiceFromRegularization }));
vi.mock("sonner", () => ({ toast: { success: toastSuccess, error: vi.fn() } }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("@/providers/society-provider", () => ({ useSociety: () => ({ activeSociety: { id: "society-1" } }) }));

import { GenerateInvoiceButton } from "./generate-invoice-button";

describe("GenerateInvoiceButton", () => {
  beforeEach(() => vi.clearAllMocks());

  it("solde positif : « Facturer » puis « Facture créée »", async () => {
    generateInvoiceFromRegularization.mockResolvedValue({ success: true, data: { invoiceId: "inv-1", invoiceType: "REGULARISATION_CHARGES" } });
    render(<GenerateInvoiceButton regularizationId="reg-1" balance={400} />);
    fireEvent.click(screen.getByRole("button", { name: /Facturer/ }));
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("Facture créée", expect.anything()));
    expect(push).toHaveBeenCalledWith("/facturation/inv-1");
  });

  it("solde négatif : « Créer l'avoir » puis « Avoir créé »", async () => {
    generateInvoiceFromRegularization.mockResolvedValue({ success: true, data: { invoiceId: "av-1", invoiceType: "AVOIR" } });
    render(<GenerateInvoiceButton regularizationId="reg-1" balance={-150} />);
    fireEvent.click(screen.getByRole("button", { name: /Créer l'avoir/ }));
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("Avoir créé", expect.anything()));
    expect(generateInvoiceFromRegularization).toHaveBeenCalledWith("society-1", "reg-1");
    expect(push).toHaveBeenCalledWith("/facturation/av-1");
  });

  it("A97 — document déjà créé par une demande simultanée : message clair et ouverture du document existant", async () => {
    generateInvoiceFromRegularization.mockResolvedValue({
      success: false,
      error: "Une facture de régularisation existe déjà pour cette période : ouverture du document existant.",
      data: { invoiceId: "inv-existing", invoiceType: "REGULARISATION_CHARGES", alreadyExists: true },
    });
    render(<GenerateInvoiceButton regularizationId="reg-1" balance={500} />);
    fireEvent.click(screen.getByRole("button", { name: /Facturer/ }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/facturation/inv-existing"));
    expect(toastSuccess).not.toHaveBeenCalled();
  });
});
