import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { MergeForm } from "./merge-form";
import { mergeCharges } from "@/actions/charge-merge";

const confirm = vi.hoisted(() => vi.fn());
vi.mock("@/components/ui/confirm-dialog", () => ({ useConfirm: () => confirm }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/actions/charge-merge", () => ({ mergeCharges: vi.fn().mockResolvedValue({ id: "b" }) }));

const a = { id: "a", invalid: false, description: "Eau", supplier: "Service", category: "Eau", recoverable: "243 €",
  period: "Mars", paid: true, payment: "", files: ["/documents?documentId=1"] };
const props = { societyId: "s", amount: 243, paid: true, drafts: 0, count: 2, token: "v", blocked: "",
  cards: [a, { ...a, id: "b", description: "Facture", paid: false, invalid: true }] };

it("exige un choix valide, une vérification et une confirmation", async () => {
  render(<MergeForm {...props} />);
  const button = screen.getByText("Fusionner les deux charges");
  expect(button).toBeDisabled();
  expect(screen.getAllByRole("radio")[1]).toBeDisabled();
  fireEvent.click(screen.getAllByRole("radio")[0]);
  expect(button).toBeDisabled();
  fireEvent.click(screen.getByRole("checkbox"));
  confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  fireEvent.click(button);
  await waitFor(() => expect(confirm).toHaveBeenCalledOnce());
  expect(mergeCharges).not.toHaveBeenCalled();
  fireEvent.click(button);
  await waitFor(() => expect(mergeCharges).toHaveBeenCalledWith("s", {
    first: "a", second: "b", preferred: "a", token: "v", validated: true,
  }));
});
it("permet de comparer sans autoriser la fusion en cas de conflit", () => {
  render(<MergeForm {...props} blocked="Deux factures fournisseurs" />);
  expect(screen.getByRole("alert")).toHaveTextContent("Deux factures");
  expect(screen.queryByText("Fusionner les deux charges")).toBeNull();
});
