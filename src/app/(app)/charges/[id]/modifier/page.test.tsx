// @vitest-environment jsdom
import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockPush, updateCharge, useSociety } = vi.hoisted(() => ({
  mockPush: vi.fn(),
  updateCharge: vi.fn(),
  useSociety: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush }),
  useParams: () => ({ id: "charge-1" }),
}));

vi.mock("next/link", () => ({
  default: ({ href, children, className }: { href: string; children: React.ReactNode; className?: string }) =>
    React.createElement("a", { href, className }, children),
}));

vi.mock("@/providers/society-provider", () => ({ useSociety }));
vi.mock("@/actions/charge", () => ({ updateCharge }));

import ModifierChargePage from "./page";

const CHARGE = {
  id: "charge-1",
  description: "Entretien ascenseur",
  amount: 1200.5,
  date: "2026-03-01",
  periodStart: "2026-01-01",
  periodEnd: "2026-12-31",
  supplierName: null,
  isPaid: false,
  building: { id: "b1", name: "Immeuble A" },
  category: { id: "c1", name: "Ascenseur" },
};

async function renderForm() {
  render(<ModifierChargePage />);
  return (await screen.findByLabelText("Montant (€) *")) as HTMLInputElement;
}

describe("Modifier une charge — saisie du montant", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // jsdom n'implémente pas scrollIntoView (utilisé par useScrollToError).
    Element.prototype.scrollIntoView = vi.fn();
    useSociety.mockReturnValue({ activeSociety: { id: "soc-1" } });
    updateCharge.mockResolvedValue({ success: true });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ json: async () => CHARGE }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("affiche le montant avec une virgule dans un champ texte", async () => {
    const champ = await renderForm();
    expect(champ).toHaveAttribute("type", "text");
    expect(champ).toHaveAttribute("inputmode", "decimal");
    expect(champ).toHaveValue("1200,50");
  });

  it("accepte « 1 234,56 » et envoie 1234.56", async () => {
    const champ = await renderForm();
    fireEvent.change(champ, { target: { value: "1 234,56" } });
    expect(champ).toHaveValue("1 234,56");
    fireEvent.submit(champ.closest("form")!);
    await waitFor(() => expect(updateCharge).toHaveBeenCalled());
    expect(updateCharge.mock.calls[0]![1]).toMatchObject({ id: "charge-1", amount: 1234.56 });
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/charges/charge-1"));
  });

  it("champ vidé : message d'erreur, aria-invalid, rien n'est envoyé", async () => {
    const champ = await renderForm();
    fireEvent.change(champ, { target: { value: "" } });
    expect(champ).toHaveValue("");
    fireEvent.submit(champ.closest("form")!);
    expect(await screen.findByRole("alert")).toHaveTextContent("Montant : champ obligatoire.");
    expect(champ).toHaveAttribute("aria-invalid", "true");
    expect(updateCharge).not.toHaveBeenCalled();
  });

  it("saisie non numérique « 12a » refusée", async () => {
    const champ = await renderForm();
    fireEvent.change(champ, { target: { value: "12a" } });
    fireEvent.submit(champ.closest("form")!);
    expect(await screen.findByRole("alert")).toHaveTextContent("Montant : saisissez un nombre");
    expect(champ).toHaveAttribute("aria-describedby", "charge-form-error");
    expect(updateCharge).not.toHaveBeenCalled();
  });
});
