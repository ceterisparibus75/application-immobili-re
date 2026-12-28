import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { AmortizationTableClient } from "./amortization-table-client";

vi.mock("@/actions/loan", () => ({}));

it("laisse le tableau en pointage partiel tant que le centime reste dû", () => {
  const date = "2027-01-02";
  const line = {
    id: "ligne", period: 1, dueDate: date, principalPayment: 100, interestPayment: 0.01,
    insurancePayment: 0, totalPayment: 100.01, remainingBalance: 0, isPaid: false,
    paidAt: null, principalPaidAt: date,
  };
  const { unmount } = render(<AmortizationTableClient societyId="soc" lines={[line]} />);
  expect(screen.getByText("partiel")).toBeInTheDocument();
  expect(screen.getByTitle("Marquer comme réglée")).toBeInTheDocument();
  unmount();
  render(<AmortizationTableClient societyId="soc" lines={[{ ...line, interestPaidAt: date, isPaid: true, paidAt: date }]} />);
  expect(screen.queryByText("partiel")).toBeNull();
  expect(screen.getByTitle("Marquer comme non réglée")).toBeInTheDocument();
});
