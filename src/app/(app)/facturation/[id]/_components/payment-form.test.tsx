// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const recordPayment = vi.fn();
vi.mock("@/actions/invoice", () => ({
  recordPayment: (...args: unknown[]) => recordPayment(...args),
}));
const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, push: vi.fn() }) }));

import PaymentForm from "./payment-form";

function ouvrir(remaining?: number) {
  render(<PaymentForm invoiceId="inv1" societyId="s1" remaining={remaining} />);
  fireEvent.click(screen.getByRole("button", { name: "Enregistrer un paiement" }));
  return screen.getByLabelText(/Montant/);
}

describe("PaymentForm — saisie du montant", () => {
  beforeEach(() => {
    // jsdom n'implémente pas scrollIntoView (utilisé par useScrollToError).
    Element.prototype.scrollIntoView = vi.fn();
    recordPayment.mockReset();
    recordPayment.mockResolvedValue({ success: true });
  });

  it("propose le reste à payer avec une virgule, champ texte décimal", () => {
    const champ = ouvrir(1234.5);
    expect(champ).toHaveAttribute("type", "text");
    expect(champ).toHaveAttribute("inputmode", "decimal");
    expect(champ).toHaveValue("1234,50");
  });

  it("accepte « 1 234,56 » et envoie 1234.56", async () => {
    const champ = ouvrir();
    fireEvent.change(champ, { target: { value: "1 234,56" } });
    fireEvent.submit(champ.closest("form")!);
    await waitFor(() => expect(recordPayment).toHaveBeenCalledTimes(1));
    expect(recordPayment).toHaveBeenCalledWith("s1", expect.objectContaining({ invoiceId: "inv1", amount: 1234.56 }));
  });

  it("refuse une saisie illisible ou nulle : message, aria-invalid, rien n'est envoyé", async () => {
    const champ = ouvrir();
    fireEvent.change(champ, { target: { value: "12a" } });
    fireEvent.submit(champ.closest("form")!);
    expect(await screen.findByRole("alert")).toHaveTextContent("Montant : saisissez un nombre");
    expect(champ).toHaveAttribute("aria-invalid", "true");
    expect(champ).toHaveAttribute("aria-describedby", "payment-form-error");

    fireEvent.change(champ, { target: { value: "0" } });
    fireEvent.submit(champ.closest("form")!);
    expect(await screen.findByRole("alert")).toHaveTextContent("au moins 0,01");
    expect(recordPayment).not.toHaveBeenCalled();
  });
});
