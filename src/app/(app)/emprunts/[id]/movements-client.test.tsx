// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const addLoanMovement = vi.fn();
vi.mock("@/actions/loan", () => ({
  addLoanMovement: (...args: unknown[]) => addLoanMovement(...args),
  deleteLoanMovement: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));

import { MovementsClient } from "./movements-client";

function renderForm() {
  render(
    <MovementsClient
      movements={[]}
      loanId="loan-1"
      societyId="soc-1"
      interestRate={2}
      currentBalance={0}
      maxAmount={null}
    />
  );
  fireEvent.click(screen.getByRole("button", { name: /Nouveau mouvement/ }));
  return screen.getByLabelText("Montant (€)");
}

describe("MovementsClient — saisie du montant", () => {
  beforeEach(() => {
    // jsdom n'implémente pas scrollIntoView (utilisé par useScrollToError).
    Element.prototype.scrollIntoView = vi.fn();
    addLoanMovement.mockReset();
    addLoanMovement.mockResolvedValue({ success: true });
  });

  it("garde la chaîne tapée et envoie « 1 234,56 » converti en 1234.56", async () => {
    const champ = renderForm();
    fireEvent.change(champ, { target: { value: "1 234,56" } });
    expect(champ).toHaveValue("1 234,56");
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(addLoanMovement).toHaveBeenCalledTimes(1));
    expect(addLoanMovement.mock.calls[0][1]).toMatchObject({ loanId: "loan-1", type: "APPORT", amount: 1234.56 });
  });

  it("refuse une saisie non numérique : message, aria-invalid, rien envoyé", async () => {
    const champ = renderForm();
    fireEvent.change(champ, { target: { value: "12a" } });
    fireEvent.submit(champ.closest("form")!);
    expect(await screen.findByRole("alert")).toHaveTextContent("Montant : saisissez un nombre");
    expect(champ).toHaveAttribute("aria-invalid", "true");
    expect(addLoanMovement).not.toHaveBeenCalled();
  });

  it("champ vide : « champ obligatoire », rien envoyé", async () => {
    const champ = renderForm();
    fireEvent.submit(champ.closest("form")!);
    expect(await screen.findByRole("alert")).toHaveTextContent("Montant : champ obligatoire.");
    expect(champ).toHaveAttribute("aria-invalid", "true");
    expect(addLoanMovement).not.toHaveBeenCalled();
  });
});
