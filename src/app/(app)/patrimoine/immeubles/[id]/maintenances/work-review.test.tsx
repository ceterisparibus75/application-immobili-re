import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { monthlyCosts, costBound, describeWork, reviewTotals, type Work } from "./work-review";
import { WorkReviewPanel } from "./work-review-panel";

afterEach(cleanup);
const today = "2027-01-02";
const job: Work = {
  id: "1", title: "Pompe", created: "2026-12-01", planned: today, done: null,
  provider: { id: "p", name: "Atelier" }, lot: { id: "l1", number: "A" },
  cost: 100.01, isPaid: true,
};
const second = { ...job, id: "2", title: "Chauffage", lot: { id: "l2", number: "B" }, cost: 49.99, isPaid: false };
const review = (...items: Work[]) => describeWork(items, today);
const open = () => fireEvent.click(screen.getByText("Coûts et points à vérifier"));
const select = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

it("comptabilise une seule fois à la réalisation, y compris au changement d’année", () => {
  const rows = review({ ...job, planned: "2026-12-31", done: today });
  expect(rows.map(r => r.year)).toEqual(["2027"]);
  expect(reviewTotals(rows).amounts?.total).toBe(10001);
});

it("additionne au centime les montants saisis et sépare le règlement indiqué", () => {
  expect(reviewTotals(review(job, second, { ...job, cost: 10.125 }))).toMatchObject({
    amounts: { total: 16013, paid: 11014, unmarked: 4999 }, missing: 0,
  });
});

it.each([null, -1, Infinity, NaN])("écarte le coût %s sans assimiler un zéro à une absence", cost => {
  expect(reviewTotals(review({ ...job, cost }, { ...second, cost: 0 }))).toMatchObject({
    missing: 1, incomplete: 1, amounts: { total: 0 },
  });
});

it("masque un cumul qui dépasse la précision en centimes", () => {
  expect(reviewTotals(review({ ...job, cost: 5e13 }, { ...second, cost: 5e13 })).amounts).toBeNull();
});

it("compte une seule fois un dossier comportant plusieurs anomalies", () => {
  const rows = review({ ...job, cost: null, planned: null, lot: { id: "unknown", number: "Lot non retrouvé" } });
  expect(rows[0].issues).toHaveLength(3);
  expect(reviewTotals(rows).incomplete).toBe(1);
});

it("ne regroupe ni les homonymes ni les interventions réalisées, passées ou sans prestataire", () => {
  const rows = review(job, { ...second, provider: { id: "x", name: "Atelier" } },
    { ...second, done: today }, { ...second, provider: null }, { ...job, provider: null },
    { ...job, planned: "2027-01-01" }, { ...second, planned: "2027-01-01" });
  expect(reviewTotals(rows).overlapping).toBe(0);
});

it("maintient le signal de planning inter-lots sans inclure le coût de l’autre lot", () => {
  render(<WorkReviewPanel jobs={[job, second]} today={today} canRead />);
  open();
  expect(screen.getByRole("status")).toHaveTextContent("150,00 €");
  select(/^Périmètre/, "l1");
  select(/^Contrôle/, "visits");
  expect(screen.getByText(/2 passages ce jour/)).toBeVisible();
  expect(screen.getByRole("status")).toHaveTextContent("100,01 €");
  expect(screen.getByRole("status")).not.toHaveTextContent("49,99 €");
  fireEvent.click(screen.getByText("Réinitialiser la sélection"));
  expect(screen.getByRole("status")).toHaveTextContent("150,00 €");
});

it("isole les montants inconnus en l’absence de date et ne propose pas les contacts sans accès", () => {
  render(<WorkReviewPanel jobs={[{ ...job, provider: null }, { ...second, planned: null, cost: null, provider: null }]}
    today={today} canRead={false} />);
  open();
  expect(screen.queryByText("Passages le même jour")).toBeNull();
  expect(screen.getByText(/Total partiel/)).toBeVisible();
  select(/^Année/, "undated");
  expect(screen.getByText(/Aucun montant exploitable/)).toBeVisible();
  expect(screen.queryByText("0,00 €")).toBeNull();
});

it("inclut les coûts au-delà de la tranche visible", () => {
  render(<WorkReviewPanel jobs={Array.from({ length: 31 }, (_, i) =>
    ({ ...job, id: String(i), title: "Ligne " + i, provider: null, cost: 1 }))} today={today} canRead={false} />);
  open();
  expect(screen.getByRole("status")).toHaveTextContent("31,00 €");
  expect(screen.queryByText(/Ligne 30/)).toBeNull();
  fireEvent.click(screen.getByText("Afficher la suite des coûts"));
  expect(screen.getByText(/Ligne 30/)).toBeVisible();
});

it("isole deux prestataires homonymes et croise le lot", () => {
  render(<WorkReviewPanel jobs={[job, { ...second, provider: { id: "q", name: "Atelier" } }]} today={today} canRead />);
  open();
  select(/^Prestataire/, "q");
  expect(screen.getByRole("status")).toHaveTextContent("49,99 €");
  expect(screen.queryByText(/Pompe/)).toBeNull();
  select(/^Périmètre/, "l1");
  expect(screen.getByRole("status")).toHaveTextContent("0 intervention");
});

it("masque les noms et les passages groupés sans accès contacts", () => {
  render(<WorkReviewPanel jobs={[job, second]} today={today} canRead={false} />);
  open();
  expect(screen.queryByLabelText(/^Prestataire/)).toBeNull();
  expect(screen.queryByText(/Atelier|passages ce jour/)).toBeNull();
});

it("distingue réalisations et prévisions sans ranger une réalisation future dans ces vues", () => {
  render(<WorkReviewPanel jobs={[job, { ...second, done: today }, { ...job, id: "3", done: "2027-01-03" }]}
    today={today} canRead />);
  open();
  select(/^Avancement/, "done");
  expect(screen.getByRole("status")).toHaveTextContent("49,99 €");
  select(/^Avancement/, "planned");
  expect(screen.getByRole("status")).toHaveTextContent("100,01 €");
  expect(screen.getByRole("status")).toHaveTextContent("1 intervention");
});

it("ne signale que les coûts positifs connus sans règlement après réalisation", () => {
  const jobs = [job, second, { ...second, cost: 0 }, { ...second, cost: null }, { ...second, cost: -1 }]
    .map((item, index) => ({ ...item, id: String(index), done: today }));
  render(<WorkReviewPanel jobs={[...jobs, { ...second, id: "6" }]} today={today} canRead />);
  open();
  select(/^Avancement/, "check");
  expect(screen.getByRole("status")).toHaveTextContent("1 intervention");
  expect(screen.getByRole("status")).toHaveTextContent("49,99 €");
});

it.each([["low", "Chauffage"], ["high", "Pompe"]])("trie les coûts %s en laissant les absents à la fin", (order, title) => {
  render(<WorkReviewPanel jobs={[{ ...job, id: "x", title: "Toit", cost: null }, job, second]} today={today} canRead />);
  open();
  select(/^Ordre des coûts/, order);
  const items = screen.getAllByRole("listitem");
  expect(items[0]).toHaveTextContent(title);
  expect(items[2]).toHaveTextContent("Toit");
});

it.each(["-1", "1.234", "6e3", "100000000000000000", "abc"])("écarte la borne incorrecte %s", raw => {
  expect(costBound(raw)).toBeNull();
});

it("sépare prix nul, absence de borne et centimes", () => {
  expect(["", "  ", "0", "0.01", "12,3", "12.34"].map(costBound)).toEqual([undefined, undefined, 0, 1, 1230, 1234]);
});

it("recherche plusieurs mots sans accents puis filtre les coûts au centime", () => {
  render(<WorkReviewPanel jobs={[{ ...job, title: "Révision pompe" }, second,
    { ...second, id: "3", title: "Pompe révision", cost: null }]} today={today} canRead />);
  open();
  select(/^Rechercher une intervention/, "POMPE revision");
  expect(screen.getByRole("status")).toHaveTextContent("2 intervention");
  select(/^Coût minimum/, "100,01");
  select(/^Coût maximum/, "100.01");
  expect(screen.getByRole("status")).toHaveTextContent("1 intervention");
  expect(screen.getByRole("status")).toHaveTextContent("100,01 €");
  select(/^Coût maximum/, "100");
  expect(screen.getByRole("alert")).toBeVisible();
  expect(screen.getByRole("status")).toHaveTextContent("0 intervention");
  fireEvent.click(screen.getByText("Réinitialiser la sélection"));
  expect(screen.getByRole("status")).toHaveTextContent("3 intervention");
});

it("ventile selon la réalisation et garde les lignes sans date ou sans coût", () => {
  const groups = monthlyCosts(review({ ...job, planned: "2026-12-30", done: today },
    { ...second, planned: null }, { ...job, planned: "2026-12-30", cost: null }, { ...job, cost: 0 }));
  expect(groups.map(g => [g.month, g.count, g.missing, g.amounts?.total])).toEqual([
    ["2026-12", 1, 1, 0], ["2027-01", 2, 0, 10001], ["undated", 1, 0, 4999],
  ]);
});

it("affiche les mois de toute la sélection et évite un faux zéro", () => {
  render(<WorkReviewPanel jobs={[{ ...job, cost: null }, { ...second, planned: null }]} today={today} canRead />);
  open();
  fireEvent.click(screen.getByText(/Coûts par mois/));
  expect(screen.getByText(/^01\/2027/)).toHaveTextContent("Coût inconnu");
  expect(screen.getByText(/^Sans date ·/)).toHaveTextContent("49,99 €");
  select(/^Périmètre/, "l1");
  expect(screen.queryByText(/^Sans date ·/)).toBeNull();
});
