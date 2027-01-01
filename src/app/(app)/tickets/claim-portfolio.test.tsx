import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { projectPayments, reviewPortfolio } from "./claim-portfolio";
import { ClaimOverview } from "./claim-overview";
import { sampleClaim } from "./claim-plan";

afterEach(cleanup);
const bill = { supplier: "Atelier Bleu", issued: "2028-01-01", amount: "12,34", reference: "AB 1", credits: [] };
const row = { name: "A", claim: { bills: [bill] }, cost: 1234, net: 234, promised: 300, estimate: false };
const other = (patch: Partial<typeof bill>) => ({ ...row, name: "B", claim: { bills: [{ ...bill, ...patch }] } });

it("distingue le coût net facturé et les estimations au centime", () => {
  expect(reviewPortfolio([row, { ...other({}), estimate: true, claim: { bills: [] }, cost: 999 }]))
    .toMatchObject({ invoiced: 1234, estimates: 999 });
});

it("ne compense pas deux sinistres avec une promesse excédentaire", () => {
  expect(reviewPortfolio([row, { ...other({}), net: 501, promised: 100 }]))
    .toMatchObject({ projected: 401, excess: [{ name: "A", amount: 66 }] });
});

it("ne signale aucun excédent quand la promesse couvre juste le reste", () => {
  expect(reviewPortfolio([{ ...row, promised: 234 }])).toMatchObject({ projected: 0, excess: [] });
});

it("rapproche une référence malgré la casse, les espaces et un montant corrigé", () => {
  const result = reviewPortfolio([row, other({ supplier: " atelier   BLEU ", reference: "ab1", amount: "12" })]);
  expect(result.alerts.map(a => a.reason)).toEqual(["Même référence"]);
});

it("rapproche des références différentes chez le même fournisseur à date et montant identiques", () => {
  const result = reviewPortfolio([row, other({ reference: "F77", amount: "12.34" })]);
  expect(result.alerts.map(a => a.reason)).toEqual(["Même date et même montant brut"]);
  expect(result.invoiced).toBe(2468);
});

it.each([{ supplier: "" }, { supplier: "Bleu Sud" }, { issued: "" }, { issued: "2028-01-02" },
  { amount: "12,33" }, { amount: "" }])("évite une correspondance non étayée %j", patch => {
  expect(reviewPortfolio([row, other({ reference: "F77", ...patch })]).alerts).toHaveLength(0);
});

it("ne double pas les alertes pour une même facture ni pour un seul dossier", () => {
  expect(reviewPortfolio([row, other({})]).alerts).toHaveLength(1);
  expect(reviewPortfolio([{ ...row, claim: { bills: [bill, { ...bill, reference: "F77" }] } }]).alerts).toHaveLength(0);
});

it("recalcule les alertes et la projection après retrait sans changer le reste actuel", () => {
  const claim = { ...sampleClaim, bills: [{ ...bill, credits: [{ reference: "AV", amount: "2,34" }] }],
    received: "8", promised: "3" };
  render(<ClaimOverview claim={claim} provisional={false} load={vi.fn()} />);
  for (const name of ["Nord", "Sud"]) {
    fireEvent.change(screen.getByLabelText(/Nom du dossier/), { target: { value: name } });
    fireEvent.click(screen.getByText("Ajouter le calcul"));
  }
  expect(screen.getByText(/Factures après avoirs/)).toHaveTextContent("20,00 €");
  expect(screen.getByText(/Même référence/)).toHaveTextContent("Nord (AB 1) — Sud (AB 1)");
  expect(screen.getByText(/Avoir de même référence/)).toHaveTextContent("Nord (AB 1 · avoir AV) — Sud (AB 1 · avoir AV)");
  expect(screen.getByText(/Brut facturé/)).toHaveTextContent("24,68 € — Avoirs déduits · 4,68 €");
  expect(screen.getByText(/Reste simulé/)).toHaveTextContent("0,00 €");
  expect(screen.getByText("Total simulé").closest("tr")).toHaveTextContent("4,00 €");
  fireEvent.click(screen.getByLabelText("Retirer Nord du tableau"));
  expect(screen.queryByText(/Même référence/)).toBeNull();
  expect(screen.queryByText(/Avoir de même référence/)).toBeNull();
  expect(screen.getByText(/Brut facturé/)).toHaveTextContent("12,34 € — Avoirs déduits · 2,34 €");
  expect(screen.getByText(/Sud · Le solde/)).toHaveTextContent("1,00 €");
});

function includeClaim(patch: Partial<typeof sampleClaim>, due?: string) {
  render(<ClaimOverview claim={{ ...sampleClaim, ...patch }} provisional={false} load={vi.fn()} />);
  fireEvent.change(screen.getByLabelText(/Nom du dossier/), { target: { value: "Fuite" } });
  if (due) fireEvent.change(screen.getByLabelText(/Date annoncée/), { target: { value: due } });
  fireEvent.click(screen.getByText("Ajouter le calcul"));
}

it("demande une nouvelle date en cas de report et attend avant de réclamer la preuve", () => {
  includeClaim({ postponed: true });
  fireEvent.click(screen.getByText(/Pièces et interventions à suivre · 1/));
  expect(screen.getByText(/Constat manquant/)).toHaveTextContent("Nouvelle date à confirmer");
  expect(screen.queryByText(/Fin des travaux à justifier/)).toBeNull();
});

it("ne réclame pas de pièces déjà indiquées disponibles", () => {
  includeClaim({ reportReady: true, proofReady: true });
  expect(screen.getByText(/Pièces et interventions à suivre · 0/)).toBeVisible();
});

it("mesure le dépassement sur devis révisé et factures nettes", () => {
  includeClaim({ revised: "2100", bills: [{ reference: "A", amount: "2250",
    credits: [{ reference: "AV", amount: "100,01" }] }] });
  expect(screen.getByText(/Fuite · \+/)).toHaveTextContent("49,99 €");
});

it.each([{ cancelled: true }, { revised: "2250" }, { bills: [] }])("évite un faux dépassement %j", patch => {
  includeClaim(patch);
  expect(screen.queryByText(/Dépassements du dernier devis/)).toBeNull();
});

it("mesure les jours de retard au jour de suivi sans modifier les encaissements", () => {
  includeClaim({ promised: "125" }, "2027-01-05");
  expect(screen.getByText(/3 j de retard/)).toBeVisible();
  fireEvent.change(screen.getByLabelText(/Date de suivi fictive/), { target: { value: "2027-01-05" } });
  expect(screen.queryByText(/j de retard/)).toBeNull();
  expect(screen.getByText("Total simulé").closest("tr")).toHaveTextContent("450,00 €");
});

const undo = () => fireEvent.click(screen.getByText("Annuler la dernière modification du tableau"));

it("annule le dernier ajout une seule fois", () => {
  includeClaim({});
  undo();
  expect(screen.queryByRole("table")).toBeNull();
  expect(screen.queryByText(/Annuler la dernière/)).toBeNull();
});

it("restaure la ligne retirée avec sa promesse et son échéance", () => {
  includeClaim({ promised: "125" }, "2027-01-05");
  fireEvent.click(screen.getByLabelText("Retirer Fuite du tableau"));
  expect(screen.queryByRole("table")).toBeNull();
  undo();
  expect(screen.getByText(/Versements partiels/)).toHaveTextContent("125,00 €");
  expect(screen.getByText(/3 j de retard/)).toBeVisible();
});

it("classe les contrôles par date et signale les reports", () => {
  const view = render(<ClaimOverview claim={{ ...sampleClaim, review: "2027-01-20" }} provisional={false} load={vi.fn()} />);
  const add = (name: string) => {
    fireEvent.change(screen.getByLabelText(/Nom du dossier/), { target: { value: name } });
    fireEvent.click(screen.getByText("Ajouter le calcul"));
  };
  add("Nord");
  view.rerender(<ClaimOverview claim={{ ...sampleClaim, postponed: true }} provisional={false} load={vi.fn()} />);
  add("Sud");
  const calendar = screen.getByText("Calendrier des contrôles fictifs");
  fireEvent.click(calendar);
  expect(calendar.closest("details")).toHaveTextContent(/08\/01\/2027 · Sud · date à reconfirmer après report.*20\/01\/2027 · Nord/);
});

it("ne classe pas une promesse sans premier versement comme partielle", () => {
  includeClaim({ promised: "200", received: "0" });
  expect(screen.queryByText(/Versements partiels/)).toBeNull();
  expect(screen.getByText(/Sans date annoncée/)).toHaveTextContent("200,00 €");
});

it("remplace puis restaure le refus sans confondre reste à charge et montant refusé", () => {
  const view = render(<ClaimOverview claim={{ ...sampleClaim, refused: true }} provisional={false} load={vi.fn()} />);
  const input = screen.getByLabelText(/Nom du dossier/);
  fireEvent.change(input, { target: { value: "Fuite" } });
  fireEvent.click(screen.getByText("Ajouter le calcul"));
  expect(screen.getByText(/Dossiers avec refus/)).toHaveTextContent("450,00 €");
  view.rerender(<ClaimOverview claim={{ ...sampleClaim, promised: "120" }} provisional={false} load={vi.fn()} />);
  fireEvent.change(input, { target: { value: "FUITE" } });
  fireEvent.click(screen.getByText(/Remplacer/));
  expect(screen.queryByText(/Dossiers avec refus/)).toBeNull();
  undo();
  expect(screen.getByText(/Dossiers avec refus/)).toHaveTextContent("450,00 €");
  expect(screen.queryByText(/Versements partiels/)).toBeNull();
});

const payments = [
  { key: "A", due: "2028-02-29", promised: 10001, net: 20000 },
  { key: "B", due: "2028-03-01", promised: 4000, net: 3000 },
  { key: "C", due: "", promised: 1001, net: 2000 },
];
it("inclut la limite et écarte les dossiers sans date sur un horizon défini", () => {
  expect(projectPayments(payments, "2028-02-29", 100, "")).toEqual({ covered: 10001, remaining: 14999 });
  expect(projectPayments(payments, "2028-02-28", 100, "")).toEqual({ covered: 0, remaining: 25000 });
});

it("arrondit les demi-centimes par dossier avant le cumul", () => {
  expect(projectPayments(payments, "", 50, "")).toEqual({ covered: 7502, remaining: 17498 });
});

it("plafonne les promesses par dossier et conserve la charge du dossier écarté", () => {
  expect(projectPayments(payments, "", 100, "A")).toEqual({ covered: 4001, remaining: 20999 });
});

it.each([0, 1, 25, 50, 75, 99, 100])("préserve le reste initial au taux %i", rate => {
  const result = projectPayments(payments, "", rate, "");
  expect(result.covered + result.remaining).toBe(25000);
  expect(result.remaining).toBeGreaterThanOrEqual(0);
});

it("combine les hypothèses, les réinitialise et préserve le tableau", () => {
  includeClaim({ promised: "300" }, "2027-01-06");
  fireEvent.click(screen.getByText(/Simuler un versement partiel/));
  const result = () => screen.getByText(/Versements simulés/);
  const change = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  expect(result()).toHaveTextContent("Reste projeté · 150,00 €");
  change(/Part simulée/, "50");
  expect(result()).toHaveTextContent("Reste projeté · 300,00 €");
  change(/Versements jusqu/, "2027-01-05");
  expect(result()).toHaveTextContent("Reste projeté · 450,00 €");
  change(/Versements jusqu/, "2027-01-06");
  change(/Dossier à écarter/, "FUITE");
  expect(result()).toHaveTextContent("Reste projeté · 450,00 €");
  fireEvent.click(screen.getByText("Rétablir toutes les promesses"));
  expect(result()).toHaveTextContent("Reste projeté · 150,00 €");
  expect(screen.getByText("Total simulé").closest("tr")).toHaveTextContent("450,00 €");
});

const credited = (name: string, reference: string, amount: string, supplier = "Atelier Bleu") => ({
  ...row, name, cost: 1234 - Math.round(Number(amount) * 100),
  claim: { bills: [{ ...bill, supplier, reference: name, credits: [{ reference, amount }] }] },
});
it("rapproche le brut et les avoirs hors devis même sans fournisseur", () => {
  expect(reviewPortfolio([credited("A", "AV1", "2.34", ""), row, { ...row, estimate: true, claim: { bills: [] } }]))
    .toMatchObject({ reconciliation: { gross: 2468, credits: 234 }, invoiced: 2234, estimates: 1234 });
});
it("repère uniquement les factures intégralement compensées", () => {
  expect(reviewPortfolio([credited("A", "AV1", "12.34"), credited("B", "AV2", "12.33")]).cancelled).toEqual(["A · A"]);
});
it("repère un même avoir sur deux factures différentes malgré le montant corrigé sans le retirer", () => {
  const x = reviewPortfolio([credited("A", "AV 1", "2"), credited("B", "av1", "3", " atelier  bleu ")]);
  expect(x.alerts.find(a => a.reason === "Avoir de même référence")?.details).toEqual(["A (A · avoir AV 1)", "B (B · avoir av1)"]);
  expect(x.invoiced).toBe(1968);
});
it.each(["", "Autre"])("ne rapproche pas les avoirs de fournisseurs distincts ou inconnus [%s]", supplier => {
  expect(reviewPortfolio([credited("A", "AV1", "2"), credited("B", "AV1", "2", supplier)]).alerts).toEqual([]);
});
