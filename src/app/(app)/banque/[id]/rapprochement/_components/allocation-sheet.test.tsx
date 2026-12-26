import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { AllocationSheet } from "./allocation-sheet";
import { getAllocationContextForTransaction, reconcileTransactionWithAllocations, type AllocationContext } from "@/actions/bank-reconciliation";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/hooks/use-scroll-to-error", () => ({ useScrollToError: () => ({ current: null }) }));
vi.mock("@/actions/bank-reconciliation", () => ({
  getAllocationContextForTransaction: vi.fn(),
  reconcileTransactionWithAllocations: vi.fn(async () => ({ success: true })),
}));

function context(id: string) {
  return {
    transactionId: id, transactionAmount: 125, transactionLabel: "Virement " + id, transactionDate: new Date(),
    remaining: 100, alreadyAllocated: 25, groups: [{
      tenantId: "t", tenantLabel: "Locataire", suggestions: [{ delta: 0, invoiceIds: ["i"] }],
      invoices: [{ id: "i", invoiceNumber: "F1", invoiceType: "APPEL_LOYER", totalTTC: 120, paidSoFar: 0,
        remaining: 120, dueDate: new Date(), status: "ENVOYEE" }],
    }],
  } as AllocationContext;
}

const sheet = (id: string) => <AllocationSheet societyId="soc" transactionId={id} onClose={vi.fn()} />;

it("ne réutilise pas les factures d’un autre virement après une réponse tardive", async () => {
  let finish!: (value: AllocationContext) => void;
  vi.mocked(getAllocationContextForTransaction)
    .mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce(context("B"));
  const view = render(sheet("A"));
  view.rerender(sheet("B"));
  await screen.findByText("Virement B");
  await act(async () => finish(context("A")));
  expect(screen.queryByText("Virement A")).not.toBeInTheDocument();
  expect(screen.getByText("Virement B")).toBeInTheDocument();
});

it("distingue un centime en plus ou en moins et transmet le disponible vérifié", async () => {
  vi.mocked(getAllocationContextForTransaction).mockResolvedValueOnce(context("C"));
  render(sheet("C"));
  const input = await screen.findByLabelText("Montant alloué à F1");
  const button = screen.getByText("Valider la ventilation");
  const enter = (value: string) => fireEvent.change(input, { target: { value } });
  enter("100,01");
  expect(button).toBeDisabled();
  enter("99,99");
  expect(screen.getByText("Surplus à la clôture")).toBeInTheDocument();
  enter("99,999");
  fireEvent.click(button);
  expect(await screen.findByRole("alert")).toHaveTextContent("deux décimales");
  expect(reconcileTransactionWithAllocations).not.toHaveBeenCalled();
  enter("100");
  expect(screen.getByText("Somme exacte")).toBeInTheDocument();
  fireEvent.click(button);
  await waitFor(() => expect(reconcileTransactionWithAllocations).toHaveBeenCalledWith(
    "soc", "C", [{ invoiceId: "i", amount: 100 }], expect.objectContaining({ expectedRemainingCents: 10000 }),
  ));
});
