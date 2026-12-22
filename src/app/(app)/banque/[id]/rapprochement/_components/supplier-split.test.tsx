import React from "react";
import { expect, it, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { ConfirmDialogProvider } from "@/components/ui/confirm-dialog";
import { reconcileSupplierSplit } from "@/actions/supplier-split";
import { SupplierSplit, type Bills } from "./supplier-split";

vi.mock("@/actions/supplier-split", () => ({
  supplierEntries: vi.fn(async () => [{ id:"entry", bank:"Banque", supplier:"Syndic", label:"Virement", version:"v" }]),
  reconcileSupplierSplit: vi.fn(async () => ({error:null})),
}));

it("ne solde la facture qu’après ventilation exacte et confirmation explicite", async () => {
  const done = vi.fn();
  const invoices = [{ id:"bill", supplierName:"Syndic", amountTTC:2502.66, currency:"EUR",
    updatedAt:new Date(),status:"VALIDATED" }] as Bills;
  render(<ConfirmDialogProvider><SupplierSplit bankAccountId="account" societyId="soc" invoices={invoices}
    bank={{id:"tx",amount:-3009.62,label:"Virement SEPA",transactionDate:new Date()}} done={done}/></ConfirmDialogProvider>);
  fireEvent.click(screen.getByText("Ventiler un débit fournisseur"));
  fireEvent.click(await screen.findByRole("radio"));
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.change(screen.getByLabelText("Référence du justificatif"),{target:{value:"Relevé de janvier"}});
  const submit = screen.getByText("Vérifier et rapprocher") as HTMLButtonElement;
  expect(submit.disabled).toBe(true);
  for (const [index,value] of ["11,74","495,22"].entries()) {
    fireEvent.click(screen.getByText("+ Ajouter un complément"));
    fireEvent.change(screen.getAllByLabelText("Motif")[index],{target:{value:"Solde "+index}});
    fireEvent.change(screen.getAllByLabelText("Montant en euros")[index],{target:{value}});
  }
  expect(submit.disabled).toBe(false);
  fireEvent.click(submit);
  const confirm = await screen.findByText("Confirmer le rapprochement");
  expect(reconcileSupplierSplit).not.toHaveBeenCalled();
  fireEvent.click(confirm);
  await waitFor(() => expect(done).toHaveBeenCalledOnce());
  expect(reconcileSupplierSplit).toHaveBeenCalledOnce();
});
