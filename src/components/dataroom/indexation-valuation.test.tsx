import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { simulateIndexation } from "@/lib/dataroom-valuation";
import { IndexationValuation } from "./indexation-valuation";
import type { Report } from "@/lib/dataroom-diligence-report";

type Rent = Parameters<typeof simulateIndexation>[0][number];
const row: Rent = { lease: "BAIL-01", asset: null, actual: 3000, frequency: "TRIMESTRIEL",
  annualHT: 500, recoverableAnnualHT: 400, lostAnnualHT: 100 };
const audit = { rows: [row], active: 3, measured: 1 } as NonNullable<Report["indexation"]>;

it("annualise les loyers chiffrés et ignore les hausses perdues ou suspendues", () => {
  const result = simulateIndexation([row, { ...row, annualHT: null }], "6", "75");
  expect(result).toMatchObject({ base: 12000, projected: 12300, excluded: 100, change: 300 });
  expect(result?.scenarios[1]).toEqual({ central: true, rate: 6, before: 200000, after: 205000, delta: 5000 });
  expect(result?.scenarios.map(x => x.rate)).toEqual([5.5, 6, 6.5]);
});

it("retient les baisses en totalité et trie par impact absolu", () => {
  const result = simulateIndexation([row, { ...row, lease: "B", annualHT: -600, recoverableAnnualHT: 0, lostAnnualHT: 0 }], "5,5", "0");
  expect(result?.change).toBe(-600);
  expect(result?.lines.map(x => x.lease)).toEqual(["B", "BAIL-01"]);
  expect(result?.scenarios[1].delta).toBe(-10909.09);
});

it.each([["", "0"],["0","50"],["6","101"],["1e2","5"],["1","-1"],["101","1"],["1",""]])(
  "refuse les hypothèses invalides %s / %s", (rate, share) => {
    expect(simulateIndexation([row], rate, share)).toBeNull();
  }
);

it("ne présente jamais un taux nul ou négatif", () => {
  expect(simulateIndexation([row], "0,50", "100")?.scenarios.map(s => s.rate)).toEqual([0.5, 1]);
  expect(simulateIndexation([], "6", "100")).toBeNull();
});

it("retire les résultats obsolètes et ne montre rien sans bail chiffré", () => {
  const { rerender } = render(<IndexationValuation audit={audit} />);
  fireEvent.click(screen.getByText("Simuler la valeur des loyers indexés"));
  expect(screen.getByText(/6 % · cible/)).toBeTruthy();
  const field = screen.getByLabelText(/Taux de capitalisation/);
  fireEvent.change(field, { target: { value: "0" } });
  expect(screen.getByRole("alert")).toBeTruthy();
  expect(screen.queryByRole("table")).toBeNull();
  fireEvent.change(field, { target: { value: "4,5" } });
  expect(screen.getByText(/4,5 % · cible/)).toBeTruthy();
  rerender(<IndexationValuation audit={{...audit, measured: 0, rows: []}} />);
  expect(screen.queryByText("Simuler la valeur des loyers indexés")).toBeNull();
});

it("réconcilie la variation avec les deux montants affichés au centime", () => {
  const result = simulateIndexation([{ ...row, actual: 3000.25 }], "6", "25");
  expect(result?.scenarios[1]).toMatchObject({ before: 200016.67, after: 201683.33, delta: 1666.66 });
});
