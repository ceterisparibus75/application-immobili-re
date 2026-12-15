// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const createBankTransaction = vi.fn();
vi.mock("@/actions/bank", () => ({
  createBankTransaction: (...args: unknown[]) => createBankTransaction(...args),
}));
const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, push: vi.fn() }) }));

import AddTransactionForm from "./add-transaction-form";

function remplir(montant: string) {
  render(<AddTransactionForm bankAccountId="ba1" societyId="s1" />);
  fireEvent.change(screen.getByLabelText("Date *"), { target: { value: "2026-12-15" } });
  fireEvent.change(screen.getByLabelText("Libellé *"), { target: { value: "Loyer lot 12" } });
  const champ = screen.getByLabelText(/Montant/);
  fireEvent.change(champ, { target: { value: montant } });
  fireEvent.submit(champ.closest("form")!);
  return champ;
}

describe("AddTransactionForm — saisie du montant", () => {
  beforeEach(() => {
    // jsdom n'implémente pas scrollIntoView (utilisé par useScrollToError).
    Element.prototype.scrollIntoView = vi.fn();
    createBankTransaction.mockReset();
    createBankTransaction.mockResolvedValue({ success: true });
  });

  it("champ texte : accepte « -1 234,56 » et envoie -1234.56", async () => {
    const champ = remplir("-1 234,56");
    expect(champ).toHaveAttribute("type", "text");
    expect(champ).toHaveAttribute("inputmode", "decimal");
    await waitFor(() => expect(createBankTransaction).toHaveBeenCalledTimes(1));
    expect(createBankTransaction).toHaveBeenCalledWith("s1", expect.objectContaining({ amount: -1234.56, label: "Loyer lot 12" }));
  });

  it("saisie illisible : message sur le champ, aria-invalid, rien n'est envoyé", async () => {
    const champ = remplir("12a");
    expect(await screen.findByRole("alert")).toHaveTextContent("Montant : saisissez un nombre");
    expect(champ).toHaveAttribute("aria-invalid", "true");
    expect(champ).toHaveAttribute("aria-describedby", "add-transaction-error");
    expect(createBankTransaction).not.toHaveBeenCalled();
  });

  it("champ vide (required contourné) : message « champ obligatoire », rien n'est envoyé", async () => {
    render(<AddTransactionForm bankAccountId="ba1" societyId="s1" />);
    const champ = screen.getByLabelText(/Montant/);
    champ.removeAttribute("required");
    fireEvent.submit(champ.closest("form")!);
    expect(await screen.findByRole("alert")).toHaveTextContent("Montant : champ obligatoire.");
    expect(createBankTransaction).not.toHaveBeenCalled();
  });
});
