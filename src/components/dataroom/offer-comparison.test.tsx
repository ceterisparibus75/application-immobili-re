import { expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { OfferComparison } from "./offer-comparison";
import { compareOffers, selectedOffersCsv, type OfferList } from "@/lib/dataroom-offer-comparison";

const base = {
  kind: "ACQUISITION",
  email: "alpha@example.com",
  status: "RECEIVED",
  amount: 900,
  conditions: "=secret bancaire, prêt",
  id: "offre-privee",
  requestId: "requete-privee",
  financing: "Mixte",
  revision: 2,
  createdAt: "2026-03-10T00:00:00Z",
  closingDays: 60,
} as const;
const bids: OfferList = [
  base,
  { ...base, id: "b", email: "beta@example.com", status: "SHORTLIST", amount: 810, closingDays: 45 },
  {
    ...base,
    id: "c",
    email: "gamma@example.com",
    financing: "Emprunt",
    amount: 920,
    closingDays: undefined,
    conditions: "  ",
  },
];
const blank = { price: "", financing: "", days: "" };

it("calcule au centime les écarts signés par rapport à la cible, y compris au format français", () => {
  const criteria = { ...blank, price: "1 000,50" };
  const { rows } = compareOffers(
    [base, { ...base, email: "a", amount: 1000.5 }, { ...base, email: "b", amount: 1100.55 }],
    2,
    criteria,
    "price",
  );
  expect(rows.map((b) => [b.delta, b.percent])).toEqual([
    [100.05, 10],
    [0, 0],
    [-100.5, -10.04],
  ]);
  expect(compareOffers(bids, 2, blank, "price").rows[0].delta).toBeNull();
});

it.each(["1.234", "-3", "0", "9999999999999", "2e5", "1 50"])(
  "suspend les critères et l’export pour %s",
  (price) => {
    const data = compareOffers(bids, 2, { price, financing: "Emprunt", days: "25" }, "targets");
    expect(data.invalidPrice).toBe(true);
    expect(data.rows.every((row) => row.gaps.length === 0)).toBe(true);
    expect(selectedOffersCsv(data, new Set(["b"]))).toBeNull();
  },
);

it("classe par écarts, complétude, délai puis prix sans modifier les références des cartes", () => {
  const data = compareOffers(bids, 2, blank, "targets");
  expect(data.rows.map((b) => b.number)).toEqual([3, 2, 1]);
  expect(data.rows[2].missing).toEqual(["Conditions", "Délai"]);
  const filtered = compareOffers(bids, 2, { ...blank, price: "850" }, "targets");
  expect(filtered.rows.map((b) => b.number)).toEqual([2, 1, 3]);
  expect(compareOffers(bids, 2, blank, "review").rows[0].number).toBe(1);
  expect(compareOffers(bids, 2, blank, "speed").rows[2].number).toBe(1);
});

it("limite le CSV à la sélection courante sans courriel, référence privée ou texte libre", () => {
  const data = compareOffers(bids, 2, { ...blank, price: "1000" }, "targets");
  const csv = selectedOffersCsv(data, new Set([base.id]))!;
  expect(csv.split("\r\n")).toHaveLength(2);
  expect(csv).toContain('"900,00";"1000,00";"Sous la cible";"100,00";"10,00"');
  expect(csv).toContain("Financement");
  expect(csv).not.toMatch(/secret|privee|example|810,00|920,00/);
  const updated = compareOffers(
    [...bids, { ...base, id: "new", status: "DECLINED", createdAt: "2026-03-11T00:00:00Z" }],
    2,
    blank,
    "price",
  );
  expect(selectedOffersCsv(updated, new Set([base.id, "new"]))).toBeNull();
  expect(selectedOffersCsv(compareOffers(bids, 3, blank, "price"), new Set(["b"]))).toBeNull();
});

it("compare la présélection sans changer le meilleur prix global puis exporte uniquement sur demande", () => {
  const save = vi.fn();
  const view = render(<OfferComparison bids={bids} revision={2} save={save} />);
  fireEvent.change(screen.getByLabelText(/Prix cible/), { target: { value: "1 000" } });
  fireEvent.click(screen.getByText(/Reprendre les présélections \(1\)/));
  expect(screen.getAllByRole("article")).toHaveLength(1);
  expect(screen.getByText(/190.*en dessous de la cible/)).toBeTruthy();
  expect(screen.getByText(/110.*de moins que le meilleur prix/)).toBeTruthy();
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Exporter la sélection CSV"));
  expect(save).toHaveBeenCalledWith(expect.any(Blob), "Comparaison-confidentielle-v2.csv");
  fireEvent.click(screen.getByText(/Revoir toutes les offres/));
  fireEvent.click(screen.getByLabelText(/Comparer l’offre de alpha/));
  fireEvent.click(screen.getByText(/Comparer la sélection \(2\)/));
  expect(screen.getAllByRole("article")).toHaveLength(2);
  fireEvent.change(screen.getByLabelText(/Délai maximum/), { target: { value: "731" } });
  expect(screen.getByRole("alert")).toBeTruthy();
  fireEvent.click(screen.getByText("Exporter la sélection CSV"));
  expect(save).toHaveBeenCalledTimes(1);
  view.rerender(<OfferComparison bids={[bids[2]]} revision={2} save={save} />);
  expect(screen.getByText(/gamma@example/)).toBeTruthy();
  expect(screen.queryByText(/alpha@example/)).toBeNull();
  expect(screen.getByText(/Comparer la sélection \(0\)/)).toBeTruthy();
});
