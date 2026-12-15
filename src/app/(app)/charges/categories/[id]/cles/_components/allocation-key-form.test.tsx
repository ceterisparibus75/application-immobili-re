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
    expect(screen.getByText("Total : 100.0 %")).toBeInTheDocument();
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
});
