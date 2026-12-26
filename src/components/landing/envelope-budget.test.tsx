import { it, expect } from "vitest";
import { screen, render, fireEvent } from "@testing-library/react";
import { packageBudget } from "./envelope-budget";
import { SolutionSimulator } from "./solution-simulator";
const pack = { quota: "500", fee: "1000,00", overage: "2,50", setup: "200", next: "100" };
it("ne reporte pas le contingent et ne refacture pas les frais initiaux", () => {
  expect(packageBudget(20, pack)).toMatchObject({
    first: { used: 240, extra: 0, cents: 120000 },
    second: { used: 1200, extra: 700, surcharge: 175000, cents: 275000 },
    total: 395000,
  });
});
it("conserve le forfait quand le volume tombe à zéro et arrondit les suppléments annuels", () => {
  expect(packageBudget(100, { ...pack, overage: "0.0015", next: "0" })).toMatchObject({
    first: { surcharge: 105 },
    second: { used: 0, cents: 100000 },
  });
});
it.each([{ quota: "1.2" }, { fee: "" }, { overage: "-1" }, { setup: "1.111" }, { next: "100001" }])(
  "rejette les paramètres invalides",
  (patch) => expect(packageBudget(20, { ...pack, ...patch })).toBeNull(),
);
it("remplace les coûts unitaires et garde les hypothèses hors du formulaire de devis", () => {
  const { container } = render(<SolutionSimulator offer="transfert" />);
  const change = (name: RegExp, value: string) =>
    fireEvent.change(screen.getByLabelText(name), { target: { value } });
  change(/Enveloppes de signature/, "20");
  change(/HT par enveloppe/, "99");
  fireEvent.click(screen.getByLabelText(/Simuler un forfait annuel/));
  expect(screen.queryByRole("link", { name: /Préparer ma demande/ })).toBeNull();
  change(/incluses par an/, pack.quota);
  change(/Montant annuel/, pack.fee);
  change(/par dépassement/, pack.overage);
  change(/Mise en service/, pack.setup);
  change(/Volume mensuel/, pack.next);
  const content = container.textContent?.replace(/\s/g, " ");
  expect(content).toContain("4 166 € à 4 646 € HT");
  const href = screen.getByRole("link", { name: /Préparer ma demande/ }).getAttribute("href")!;
  expect(href).toContain("signatures=20");
  expect(href).not.toMatch(/500|1000|2,50|200/);
  fireEvent.click(screen.getByText("Réinitialiser"));
  expect(screen.queryByLabelText(/Montant annuel/)).toBeNull();
});
