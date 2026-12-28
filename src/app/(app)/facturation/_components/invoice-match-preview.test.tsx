import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { InvoiceMatchPreview } from "./invoice-match-preview";

it("teste la rectification, le règlement complet et la reprise de l’exemple", () => {
  const { rerender } = render(<InvoiceMatchPreview key="a" />);
  fireEvent.click(screen.getByText(/Simuler un rapprochement/));
  const status = screen.getByRole("status");
  expect(status).toHaveTextContent("Reste dû 450,00");
  expect(status).toHaveTextContent("Suspendre");
  fireEvent.change(screen.getByLabelText(/Preuve de remise/), { target: { value: "verified" } });
  expect(status).toHaveTextContent("24 h");
  fireEvent.change(screen.getByLabelText(/Deuxième montant/), { target: { value: "800" } });
  expect(status).toHaveTextContent("Reste dû 0,00");
  rerender(<InvoiceMatchPreview key="b" />);
  expect(screen.getByRole("status")).toHaveTextContent("Reste dû 450,00");
  fireEvent.change(screen.getByLabelText(/Deuxième montant/), { target: { value: "800" } });
  fireEvent.change(screen.getByLabelText(/Origine du deuxième/), { target: { value: "replay" } });
  expect(screen.getByRole("status")).toHaveTextContent("Reste dû 800,00");
  fireEvent.change(screen.getByLabelText(/Deuxième pièce/), { target: { value: "copy" } });
  expect(screen.queryByLabelText(/Preuve de remise/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /Réinitialiser/ }));
  expect(screen.getByRole("status")).toHaveTextContent("Reste dû 450,00");
  expect(screen.getByRole("status")).toHaveTextContent("Suspendre");
});
