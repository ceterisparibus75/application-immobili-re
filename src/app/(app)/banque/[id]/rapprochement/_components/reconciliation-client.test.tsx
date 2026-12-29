import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import ReconciliationClient from "./reconciliation-client";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/components/ui/confirm-dialog", () => ({ useConfirm: () => vi.fn() }));
const reconcileLoan = vi.hoisted(() => vi.fn());
vi.mock("@/actions/bank-reconciliation", () => ({ reconcileWithLoanLine: reconcileLoan }));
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

it.each([[-0.01, false, true], [-100.01, false, true], [-0.01, true, false], [-0.02, false, false]] as const)(
  "affiche le centime et le total, débit %s et intérêts déjà pointés %s", async (amount, paid, eligible) => {
    const date = new Date("2027-01-02");
    render(<ReconciliationClient initialId="tx" focused societyId="soc" bankAccountId="bank"
      transactions={[{ id: "tx", transactionDate: date, amount, label: "Test", reference: null, journalEntryId: null }]}
      payments={[]} pendingInvoices={[]} supplierInvoices={[]} suggestions={[]} balanceAdjustments={[]}
      loanLines={[{ id: "line", period: 1, dueDate: date, principalPayment: 100, interestPayment: 0.01,
        insurancePayment: 0, totalPayment: 100.01, principalPaidAt: null, interestPaidAt: paid ? date : null,
        insurancePaidAt: null, principalBankTransactionId: null, interestBankTransactionId: paid ? "old" : null,
        insuranceBankTransactionId: null, loan: { id: "loan", label: "Emprunt fictif", lender: "Test" } }]} />);
    fireEvent.click(screen.getByRole("tab", { name: /Prêts/ }), { button: 0 });
    expect(await screen.findByText(/Intérêts 0,01 €/)).toBeInTheDocument();
    expect(screen.getByText("100,01 €")).toBeInTheDocument();
    expect(!!screen.queryByRole("button", { name: "Rapprocher" })).toBe(eligible);
  },
);

it("affiche le conflit et invite à actualiser sans relancer le rapprochement", async () => {
  const error = "Une autre opération a modifié les données de ce rapprochement. Actualisez la page et vérifiez le débit et l’échéance avant de réessayer.";
  reconcileLoan.mockResolvedValueOnce({ success: false, error });
  const date = new Date("2026-03-05");
  render(<ReconciliationClient initialId="tx" focused societyId="soc" bankAccountId="bank"
    transactions={[{ id: "tx", transactionDate: date, amount: -0.01, label: "Test", reference: null, journalEntryId: null }]}
    payments={[]} pendingInvoices={[]} supplierInvoices={[]} suggestions={[]} balanceAdjustments={[]}
    loanLines={[{ id: "line", period: 1, dueDate: date, principalPayment: 100, interestPayment: 0.01,
      insurancePayment: 0, totalPayment: 100.01, principalPaidAt: null, interestPaidAt: null, insurancePaidAt: null,
      principalBankTransactionId: null, interestBankTransactionId: null, insuranceBankTransactionId: null,
      loan: { id: "loan", label: "Emprunt fictif", lender: "Test" } }]} />);
  fireEvent.click(screen.getByRole("tab", { name: /Prêts/ }), { button: 0 });
  fireEvent.click(await screen.findByRole("button", { name: "Rapprocher" }));
  expect(await screen.findByText(error)).toBeInTheDocument();
  expect(reconcileLoan).toHaveBeenCalledTimes(1);
});

it("explique le débit ambigu sans proposer de pointage", async () => {
  const date = new Date("2026-03-05");
  render(<ReconciliationClient initialId="tx" focused societyId="soc" bankAccountId="bank"
    transactions={[{ id: "tx", transactionDate: date, amount: -0.01, label: "Test", reference: null, journalEntryId: null }]}
    payments={[]} pendingInvoices={[]} supplierInvoices={[]} suggestions={[]} balanceAdjustments={[]}
    loanLines={[{ id: "line", period: 1, dueDate: date, principalPayment: 100, interestPayment: 0.01,
      insurancePayment: 0.01, totalPayment: 100.02, principalPaidAt: null, interestPaidAt: null, insurancePaidAt: null,
      principalBankTransactionId: null, interestBankTransactionId: null, insuranceBankTransactionId: null,
      loan: { id: "loan", label: "Emprunt fictif", lender: "Test" } }]} />);
  fireEvent.click(screen.getByRole("tab", { name: /Prêts/ }), { button: 0 });
  expect(await screen.findByText(/justificatif/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Rapprocher" })).toBeNull();
});
