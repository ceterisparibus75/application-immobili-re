import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import {
  InvoiceLinesEditor,
  computeInvoiceLineTotals,
  parseInvoiceLines,
  toInvoiceLineDrafts,
} from "./invoice-lines-editor";

describe("parseInvoiceLines", () => {
  it("envoie au serveur la même forme de lignes qu'avant (nombres)", () => {
    const drafts = toInvoiceLineDrafts([{ label: "Loyer", quantity: 1, unitPrice: 850.5, vatRate: 20 }]);
    expect(parseInvoiceLines(drafts)).toEqual({
      ok: true,
      lines: [{ label: "Loyer", quantity: 1, unitPrice: 850.5, vatRate: 20 }],
    });
  });

  it("accepte la virgule décimale", () => {
    const r = parseInvoiceLines([{ label: "Charges", quantity: "0,5", unitPrice: "120,40", vatRate: "5.5" }]);
    expect(r).toEqual({ ok: true, lines: [{ label: "Charges", quantity: 0.5, unitPrice: 120.4, vatRate: 5.5 }] });
  });

  it("signale la ligne et le champ fautifs", () => {
    const r = parseInvoiceLines([
      { label: "Loyer", quantity: "1", unitPrice: "100", vatRate: "20" },
      { label: "Charges", quantity: "", unitPrice: "100", vatRate: "20" },
    ]);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.index).toBe(1);
      expect(r.error.field).toBe("quantity");
      expect(r.error.message).toContain("Ligne 2");
    }
  });
});

describe("computeInvoiceLineTotals", () => {
  it("compte une saisie incomplète pour 0 pendant la frappe", () => {
    expect(
      computeInvoiceLineTotals([
        { label: "A", quantity: "2", unitPrice: "100", vatRate: "20" },
        { label: "B", quantity: "", unitPrice: "50", vatRate: "20" },
      ])
    ).toEqual({ ht: 200, vat: 40, ttc: 240 });
  });
});

describe("InvoiceLinesEditor", () => {
  it("relie les libellés aux champs et nomme le bouton de suppression", () => {
    render(
      <InvoiceLinesEditor
        lines={[{ label: "Loyer", quantity: "1", unitPrice: "850", vatRate: "20" }]}
        onChange={vi.fn()}
      />
    );
    expect(screen.getByLabelText("Quantité (ligne 1)")).toHaveValue("1");
    expect(screen.getByLabelText("Prix unitaire HT en euros (ligne 1)")).toHaveValue("850");
    expect(screen.getByRole("button", { name: "Supprimer la ligne" })).toBeDisabled();
  });

  it("garde la saisie telle quelle (champ vide possible)", () => {
    const onChange = vi.fn();
    render(
      <InvoiceLinesEditor
        lines={[{ label: "Loyer", quantity: "1", unitPrice: "850", vatRate: "20" }]}
        onChange={onChange}
      />
    );
    fireEvent.change(screen.getByLabelText("Quantité (ligne 1)"), { target: { value: "" } });
    expect(onChange).toHaveBeenCalledWith([{ label: "Loyer", quantity: "", unitPrice: "850", vatRate: "20" }]);
  });
});
