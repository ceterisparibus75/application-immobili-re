import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SaleComparison } from "./sale-comparison";
import { compareSale, example } from "./sale-model";

describe("Simulation de cession", () => {
  it("compare les soldes après frais et distingue le rendement", () => {
    const result = compareSale(example)!;
    expect(result.A).toEqual({ net: 82500000, yieldRate: 0.06 });
    expect(result.B.net).toBe(81500000);
    expect(result.difference).toBe(1000000);
  });
  it("conserve égalité, déficit, rendement négatif et centime", () => {
    const draft = { ...example, priceA: "0,10", priceB: "0.30", costsA: "0", costsB: "0,20", rent: "0" };
    const result = compareSale(draft)!;
    expect(result.difference).toBe(0);
    expect(result.A.net).toBe(-64999990);
    expect(result.A.yieldRate).toBeLessThan(0);
    expect(compareSale({ ...draft, priceB: "0,31" })?.difference).toBe(-1);
  });
  it.each(["", "0", "-1", "1.234", "1e10", "1234567890123", "1 000"])("refuse le prix %s", priceA => {
    expect(compareSale({ ...example, priceA })).toBeNull();
  });
  it("ouvre la comparaison, revoit les hypothèses, puis repart à zéro sur une autre fiche", () => {
    const view = render(<SaleComparison key="societe1" />);
    fireEvent.click(screen.getByText("Comparer deux offres de cession"));
    const remember = screen.getByRole("button", { name: /Mémoriser/ });
    fireEvent.click(remember);
    expect(remember).toBeDisabled();
    const price = screen.getByLabelText("Prix proposé A (€)");
    fireEvent.change(price, { target: { value: "" } });
    expect(remember).toBeDisabled();
    expect(screen.getByRole("alert")).toBeVisible();
    fireEvent.change(price, { target: { value: "700" } });
    expect(screen.getByText("À financer")).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent("offre B");
    fireEvent.click(screen.getByText("Revoir la version 1"));
    expect(price).toHaveValue("1500000");
    expect(screen.getByRole("status")).toHaveTextContent("offre A");
    view.rerender(<SaleComparison key="societe2" />);
    expect(screen.queryByText("Revoir la version 1")).toBeNull();
  });
  it("borne l’historique sans écraser la première version", () => {
    render(<SaleComparison />);
    fireEvent.click(screen.getByText("Comparer deux offres de cession"));
    const remember = screen.getByText("Mémoriser cette comparaison");
    for (let i = 1; i <= 20; i++) {
      fireEvent.change(screen.getByLabelText("Prix proposé A (€)"), { target: { value: String(i) } });
      fireEvent.click(remember);
    }
    fireEvent.click(screen.getByText("Revoir la version 1"));
    expect(screen.getByLabelText("Prix proposé A (€)")).toHaveValue("1");
    expect(remember).toBeDisabled();
  });
});
