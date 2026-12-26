import { expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { OfferComparison } from "./offer-comparison";
import { compareOffers, selectedOffersCsv, signingWindow, type OfferList } from "@/lib/dataroom-offer-comparison";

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

it("compare les dépôts de la même adresse sur la seule version active et protège le CSV", () => {
  const previous = { ...base, id: "old", email: "ALPHA@example.com", amount: 890.51,
    financing: "Emprunt", closingDays: 70, conditions: "Ancienne réserve", createdAt: "2026-03-08T00:00:00Z" } as const;
  const list: OfferList = [previous, base, { ...previous, id: "v1", revision: 1 },
    { ...previous, id: "other", email: "other@example.com" },
    { ...previous, id: "bank", kind: "FINANCING", rate: 3, months: 180, fees: 100 }];
  const comparison = compareOffers(list, 2, blank, "price");
  expect(comparison.rows[0].changes).toHaveLength(1);
  expect(comparison.rows[0].changes[0]).toMatchObject({
    price: 9.49, delay: -10, termsChanged: true, fundingChanged: true, previous: { id: "old" },
  });
  expect(selectedOffersCsv(comparison, new Set([base.id]))).not.toMatch(/Ancienne|890,51|old|example/);
  render(<OfferComparison bids={list} revision={2} save={vi.fn()} />);
  fireEvent.click(screen.getByText(/Évolution de l’offre/));
  expect(screen.getByText(/Hausse de 9,49/)).toBeTruthy();
  expect(screen.getByText("Délai réduit de 10 j")).toBeTruthy();
  expect(screen.getByText("Financement précédent · Emprunt")).toBeTruthy();
  expect(screen.getByText(/Conditions modifiées/)).toBeTruthy();
});

it("calcule en jours civils au changement d’heure et lors d’une année bissextile", () => {
  expect(signingWindow("2028-02-28", "2028-03-01", 2)).toEqual({
    signature: "01/03/2028", latest: "28/02/2028", margin: 0,
  });
  expect(signingWindow("2026-03-28", "", 2)).toMatchObject({ signature: "30/03/2026", latest: null });
  expect(signingWindow("", "2026-10-26", 2)).toMatchObject({ signature: null, latest: "24/10/2026" });
  expect(signingWindow("2026-02-29", "", 3)).toHaveProperty("error");
  expect(signingWindow("2026-01-02", "2026-01-01", 15)).toHaveProperty("error");
  expect(signingWindow("2026-01-01", "", 0)).toHaveProperty("error");
});

it("distingue marge, dépassement et délai à confirmer sans accepter une offre", () => {
  const save = vi.fn();
  render(<OfferComparison bids={bids} revision={2} save={save} />);
  fireEvent.click(screen.getByText("Simuler les dates de signature"));
  fireEvent.change(screen.getByLabelText("Acceptation envisagée"), { target: { value: "2028-01-01" } });
  fireEvent.change(screen.getByLabelText("Signature souhaitée au plus tard"), { target: { value: "2028-02-20" } });
  expect(screen.getByText("Marge de 5 j")).toBeTruthy();
  expect(screen.getByText("Dépassement de 10 j")).toBeTruthy();
  expect(screen.getByText(/Délai à confirmer/)).toBeTruthy();
  fireEvent.click(screen.getByText("Effacer les dates"));
  expect(screen.queryByText(/Signature estimée/)).toBeNull();
  expect(save).not.toHaveBeenCalled();
});
