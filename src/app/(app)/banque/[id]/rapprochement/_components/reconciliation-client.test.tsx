import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import ReconciliationClient from "./reconciliation-client";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/components/ui/confirm-dialog", () => ({ useConfirm: () => vi.fn() }));
vi.mock("@/actions/bank-reconciliation", () => ({}));
vi.mock("@/actions/supplier-split", () => ({}));

it.each([[-0.43, false], [-826.75, true], [-25.56, true], [-826.74, false]] as const)(
  "depuis À traiter, débit %s et échéance de prêt", async (amount, eligible) => {
    render(<ReconciliationClient initialId="tx" focused societyId="soc" bankAccountId="bank"
      transactions={[{ id: "tx", transactionDate: new Date(), amount, label: "Test", reference: null, journalEntryId: null }]}
      payments={[]} pendingInvoices={[]} supplierInvoices={[]} suggestions={[]} balanceAdjustments={[]}
      loanLines={[{ id: "line", period: 1, dueDate: new Date(), principalPayment: 801.19, interestPayment: 25.56,
        insurancePayment: 0, totalPayment: 826.75, principalPaidAt: null, interestPaidAt: null, insurancePaidAt: null,
        principalBankTransactionId: null, interestBankTransactionId: null, insuranceBankTransactionId: null,
        loan: { id: "loan", label: "Emprunt fictif", lender: "Banque" } }]} />);
    fireEvent.click(screen.getByRole("tab", { name: /Prêts/ }), { button: 0 });
    await screen.findByText("Emprunt fictif");
    expect(!!screen.queryByRole("button", { name: "Rapprocher" })).toBe(eligible);
  },
);
