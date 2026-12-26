import { expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { PurchaseScenario } from "./purchase-scenario";
import { simulateIndexation, testPurchase } from "@/lib/dataroom-valuation";

const row = {
  lease: "A",
  asset: null,
  frequency: "TRIMESTRIEL",
  actual: 3000,
  annualHT: 2500,
  recoverableAnnualHT: 2000,
  lostAnnualHT: 500,
} as const;
const model = simulateIndexation([row], "6", "50")!;
it("applique la vacance avant les charges et rapporte le net au prix", () => {
  expect(testPurchase(model, "200 000,00", "800", "10", "5,45")).toMatchObject({
    before: 10000,
    after: 10900,
    required: 10900,
    beforeYield: 5,
    afterYield: 5.45,
    margin: 0,
    maximumPrice: 200000,
    minimumShare: 50,
  });
});
it("n’attribue ni pertes ni hausses impossibles au scénario", () => {
  expect(testPurchase(model, "300000", "800", "10", "5")).toMatchObject({
    minimumShare: null,
    deficit: 3200,
  });
  expect(testPurchase(model, "200000", "800", "10", "5")?.minimumShare).toBe(0);
  expect(testPurchase(model, "200000", "800", "100", "5")).toMatchObject({
    maximumPrice: 0,
    after: -800,
    minimumShare: null,
  });
});
it("conserve les baisses et calcule le seuil au centième de point supérieur", () => {
  const mixed = simulateIndexation(
    [row, { ...row, annualHT: -1000, recoverableAnnualHT: 0, lostAnnualHT: 0 }],
    "6",
    "100",
  )!;
  expect(testPurchase(mixed, "480001", "0", "0", "5")?.minimumShare).toBe(50.01);
});
it.each([
  ["0", "1", "0", "5"],
  ["1e7", "1", "0", "5"],
  ["1", "-1", "0", "5"],
  ["1", "1", "101", "5"],
  ["1", "1", "1", "0"],
])("rejette les hypothèses invalides", (a, b, c, d) => expect(testPurchase(model, a, b, c, d)).toBeNull());
it("actualise et retire les chiffres lorsque le prix est effacé", () => {
  render(<PurchaseScenario model={model} />);
  const price = screen.getByLabelText(/Prix étudié/);
  fireEvent.change(price, { target: { value: "200000" } });
  expect(screen.getByText(/Objectif atteint sans hausse/)).toBeTruthy();
  fireEvent.change(price, { target: { value: "" } });
  expect(screen.queryByText(/Objectif atteint/)).toBeNull();
});

it("ne valide jamais un prix dépassant le plafond de quelques centimes", () => {
  const unchanged = simulateIndexation([row], "6", "0")!;
  expect(testPurchase(unchanged, "240000,09", "0", "0", "5")).toMatchObject({
    maximumPrice: 240000,
    required: 12000.01,
    minimumShare: 0.01,
  });
  expect(testPurchase(unchanged, "1", "0", "100", "0,01")).toMatchObject({
    required: 0.01,
    maximumPrice: 0,
    minimumShare: null,
  });
});
