import { cleanup, render, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { repairHistory, compareOptions } from "./recurrence";
import { RecurrencePanel } from "./recurrence-panel";
import type { Work } from "./work-review";

afterEach(cleanup);
const today = "2028-03-01";
const job: Work = {
  id: "1", title: "Pompe eau", planned: null, done: today, created: "2027-01-01",
  lot: { id: "A", number: "12" }, provider: null, isPaid: false, cost: 100.01,
};
const earlier = { ...job, id: "2", title: "  POMPE   eau ", done: "2028-02-29", cost: 49.99 };

it("regroupe par identifiant de lot même si les numéros se ressemblent", () => {
  const { history, unidentified } = repairHistory([
    job, earlier, { ...job, lot: null }, { ...job, lot: { id: "B", number: "12" } },
    { ...job, lot: { id: "unknown", number: "?" } }, { ...job, title: "" },
  ], today, 90, 7);
  expect(unidentified).toBe(2);
  expect(history).toHaveLength(3);
  expect(history[0]).toMatchObject({ intervals: [1], close: 1, total: 15000 });
});

it("ignore les prévisions, dates futures et interventions hors période", () => {
  const { history } = repairHistory([job, earlier, { ...job, done: null, planned: today },
    { ...job, done: "2028-03-02" }, { ...job, done: "2028-02-28" }], today, 2, 1);
  expect(history[0].dates).toEqual([today, "2028-02-29"]);
});

it("compte les jours distincts et additionne les coûts ligne par ligne sans inventer les montants absents", () => {
  const { history } = repairHistory([job, earlier, { ...job, id: "3", cost: null },
    { ...job, id: "4", cost: 1.005, done: "2028-02-22" }], today, 90, 7);
  expect(history[0]).toMatchObject({ close: 2, intervals: [1, 7], total: 15101, missing: 1 });
  expect(repairHistory([{ ...job, cost: null }], today, 90, 7).history[0].total).toBeNull();
});

it("ne compense pas une dépense passée avec un coût futur", () => {
  expect(compareOptions("1 000,00", "350", "3")).toMatchObject({ difference: 5000, threshold: 3 });
  expect(compareOptions("1 000,00", "350", "2")).toMatchObject({ difference: -30000 });
  expect(compareOptions("0,30", "0.10", "3")).toMatchObject({ difference: 0, threshold: 3 });
});

it.each([["1", "0", "2"], ["-1", "1", "2"], ["1", "0.001", "1"], ["1", "1", "1.5"], ["1", "1", "1000"]])(
  "écarte les saisies %s, %s et %s", (a, b, n) => expect(compareOptions(a, b, n)).toBeNull());

it("compare les options et efface les hypothèses au changement de lot", async () => {
  render(<RecurrencePanel today={today} jobs={[job, earlier, { ...job, id: "3", lot: null }]} />);
  fireEvent.click(screen.getByText("Interventions répétées et remplacement"));
  expect(await screen.findByText(/Coût connu TTC/)).toHaveTextContent("150,00 €");
  const change = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  change(/Remplacement TTC/, "1000");
  change(/Une réparation TTC/, "350");
  change(/Réparations envisagées/, "3");
  expect(screen.getByText(/Remplacer coûterait/)).toHaveTextContent("50,00 €");
  change(/Historique à afficher/, "all");
  const option = screen.getByText(/Tout l’immeuble · Pompe/);
  change(/Lot et intervention/, (option as HTMLOptionElement).value);
  expect(screen.getByLabelText(/Remplacement TTC/)).toHaveValue("");
});
