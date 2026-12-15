// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { setAllocationKey } = vi.hoisted(() => ({ setAllocationKey: vi.fn() }));

vi.mock("@/actions/allocation-key", () => ({ setAllocationKey }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { AllocationKeyForm } from "./allocation-key-form";

const INITIAL = {
  entries: [
    { lotId: "l1", lotNumber: "1", lotArea: 50, percentage: 50 },
    { lotId: "l2", lotNumber: "2", lotArea: 50, percentage: 50 },
  ],
} as unknown as Parameters<typeof AllocationKeyForm>[0]["initialData"];

function renderForm() {
  render(<AllocationKeyForm societyId="soc-1" categoryId="cat-1" categoryName="Ascenseur" initialData={INITIAL} />);
  return {
    lot1: screen.getByLabelText("Part du lot 1 (%)") as HTMLInputElement,
    lot2: screen.getByLabelText("Part du lot 2 (%)") as HTMLInputElement,
    save: screen.getByRole("button", { name: /Enregistrer/ }),
  };
}

describe("AllocationKeyForm — saisie des parts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setAllocationKey.mockResolvedValue({ success: true });
  });

  it("accepte la virgule décimale et envoie des nombres", async () => {
    const { lot1, lot2, save } = renderForm();
    fireEvent.change(lot1, { target: { value: "33,5" } });
    fireEvent.change(lot2, { target: { value: "66,5" } });
    expect(screen.getByText("Somme : 100,00 %")).toBeInTheDocument();
    fireEvent.click(save);
    await waitFor(() => expect(setAllocationKey).toHaveBeenCalled());
    expect(setAllocationKey.mock.calls[0]![1]).toEqual({
      categoryId: "cat-1",
      entries: [
        { lotId: "l1", percentage: 33.5 },
        { lotId: "l2", percentage: 66.5 },
      ],
    });
  });

  it("le champ peut être vidé pendant la frappe sans être corrigé", () => {
    const { lot1 } = renderForm();
    fireEvent.change(lot1, { target: { value: "" } });
    expect(lot1).toHaveValue("");
  });

  it("une part invalide est signalée sur le champ et rien n'est envoyé", async () => {
    const { lot1, lot2, save } = renderForm();
    // Total à 100 pour que le bouton reste actif, mais une saisie invalide.
    fireEvent.change(lot1, { target: { value: "100" } });
    fireEvent.change(lot2, { target: { value: "0x" } });
    fireEvent.click(save);
    expect(await screen.findByRole("alert")).toHaveTextContent("Part du lot 2 : saisissez un nombre");
    expect(lot2).toHaveAttribute("aria-invalid", "true");
    expect(lot1).not.toHaveAttribute("aria-invalid");
    expect(setAllocationKey).not.toHaveBeenCalled();
  });

  it("A95 — 50,2 % + 50,2 % : somme et écart affichés, enregistrement bloqué, « Normaliser » ramène à 50 / 50", async () => {
    const { lot1, lot2, save } = renderForm();
    fireEvent.change(lot1, { target: { value: "50,2" } });
    fireEvent.change(lot2, { target: { value: "50,2" } });
    expect(screen.getByRole("alert")).toHaveTextContent("Somme : 100,40 % · écart : +0,40 point");
    expect(save).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: /Normaliser/ }));
    expect(lot1).toHaveValue("50");
    expect(lot2).toHaveValue("50");
    expect(save).not.toBeDisabled();
  });

  it("A96 — un lot ajouté depuis à l'immeuble apparaît à 0 % avec la mention « Nouveau lot : à répartir »", () => {
    const initial = {
      entries: [
        { lotId: "l1", lotNumber: "1", lotArea: 50, percentage: 50, isNew: false },
        { lotId: "l2", lotNumber: "2", lotArea: 50, percentage: 50, isNew: false },
        { lotId: "l3", lotNumber: "C", lotArea: 30, percentage: 0, isNew: true },
      ],
    } as unknown as Parameters<typeof AllocationKeyForm>[0]["initialData"];
    render(<AllocationKeyForm societyId="soc-1" categoryId="cat-1" categoryName="Ascenseur" initialData={initial} />);
    expect(screen.getByLabelText("Part du lot C (%)")).toHaveValue("0");
    expect(screen.getByText("Nouveau lot : à répartir")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("lot C");
  });
});
