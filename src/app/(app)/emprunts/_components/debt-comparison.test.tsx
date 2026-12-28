import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { DebtComparison } from "./debt-comparison";

it("ouvre le comparateur, modifie une seule offre, rétablit les hypothèses et change de société", async () => {
  const { rerender } = render(<DebtComparison key="A" />);
  fireEvent.click(screen.getByText(/Comparer deux financements/));
  const panel = within(await screen.findByRole("group", { name: "Offre A" }));
  expect(panel.getByText("28/02/2027")).toBeInTheDocument();
  expect(panel.getByText(/80,00 %/)).toBeInTheDocument();
  fireEvent.change(panel.getByLabelText("Taux annuel (%)"), { target: { value: "" } });
  expect(panel.getByRole("status")).toHaveTextContent("Non calculable");
  expect(screen.getAllByText(/80,00 %/)).toHaveLength(1);
  fireEvent.click(screen.getByText("Rétablir l’exemple"));
  expect(screen.getAllByText(/80,00 %/)).toHaveLength(2);
  fireEvent.change(screen.getByLabelText("Revenu net annuel avant dette (€)"), { target: { value: "-500" } });
  expect(screen.getAllByText(/Le revenu ne couvre pas/)).toHaveLength(2);
  rerender(<DebtComparison key="B" />);
  expect(screen.queryByDisplayValue("-500")).toBeNull();
});
