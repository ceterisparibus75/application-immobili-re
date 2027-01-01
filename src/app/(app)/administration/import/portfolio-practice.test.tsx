import { storageCalendar, storageEstimate, storageTarget } from "./storage-practice";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import BulkImportPage from "../../import/en-masse/page";
import { importEntities, parseImportFileAction } from "@/actions/import";
import { plans } from "@/components/landing/data";
import { PLANS } from "@/lib/stripe";
import { PortfolioPractice, exercises, reconcile, samplePlans } from "./portfolio-practice";

vi.mock("@/lib/env", () => ({ env: {} }));
const society = vi.hoisted(() => ({ id: "demo" }));
vi.mock("@/providers/society-provider", () => ({ useSociety: () => ({ activeSociety: society }) }));
vi.mock("@/components/ui/confirm-dialog", () => ({ useConfirm: () => vi.fn() }));
vi.mock("@/actions/import", () => ({ importEntities: vi.fn(), parseImportFileAction: vi.fn() }));

it.each(exercises)("réconcilie $title dans chaque société", ({ ledger, rows, advice }) => {
  const report = reconcile(ledger, rows);
  expect(report.some(item => !item.ok)).toBe(Boolean(advice));
  expect(reconcile(ledger, [...ledger].reverse()).every(item => item.ok && item.delta === 0)).toBe(true);
});

it("détecte deux erreurs même si le total reste juste", () => {
  const { ledger, rows } = exercises[4];
  expect(reconcile(ledger, rows).map(item => item.delta)).toEqual([0, 85025, -85025]);
  expect(reconcile(ledger, [ledger[1], ...ledger.slice(1)])[0].ok).toBe(false);
  expect(reconcile(exercises[3].ledger, exercises[3].rows)[0].delta).toBe(-25);
});

it("vérifie la grille de simulation sans service de vente", () => {
  for (const plan of samplePlans) {
    expect(plans.find(item => item.name === plan.name)?.price).toBe(plan.price);
    expect(Object.values(PLANS)).toContainEqual(expect.objectContaining({
      name: plan.name, maxUsers: plan.users, maxLots: plan.lots, maxSocieties: plan.companies,
    }));
  }
});

it("guide depuis Import en masse sans lancer d’import", () => {
  render(<BulkImportPage />);
  fireEvent.click(screen.getByText("Essayer une reprise fictive"));
  const scenario = screen.getByLabelText(/Exemple à vérifier/);
  fireEvent.change(scenario, { target: { value: "1" } });
  expect(screen.queryByText(/Simulation ·/)).toBeNull();
  fireEvent.click(screen.getByText("Appliquer la correction fictive"));
  expect(screen.getByText(/Starter · 19/)).toBeVisible();
  const users = screen.getByLabelText(/Utilisateurs fictifs/);
  fireEvent.change(users, { target: { value: "3" } });
  expect(screen.getByText(/Pro · 79/)).toBeVisible();
  fireEvent.change(users, { target: { value: "6" } });
  expect(screen.getByText(/Enterprise · 199/)).toBeVisible();
  fireEvent.click(screen.getByText("Revoir l’écart initial"));
  expect(screen.queryByText(/Simulation ·/)).toBeNull();
  expect(importEntities).not.toHaveBeenCalled();
  expect(parseImportFileAction).not.toHaveBeenCalled();
});

it("explique le doublon Atlas et revient au registre sans import", () => {
  render(<BulkImportPage />);
  fireEvent.click(screen.getByText("Essayer une reprise fictive"));
  const scenario = screen.getByLabelText(/Exemple à vérifier/);
  fireEvent.change(scenario, { target: { value: "1" } });
  const report = () => screen.getByText(/^Atlas ·/).parentElement?.textContent?.replace(/\s/g, "");
  expect(report()).toContain("17855,25€");
  expect(report()).toContain("+850,25€");
  expect(report()).toContain("L1endoublon");
  fireEvent.click(screen.getByText("Appliquer la correction fictive"));
  expect(report()).toContain("20lignespour20lotsattendus·17005,00€parmois");
  expect(report()).toContain("Écart·0,00€");
  fireEvent.change(scenario, { target: { value: "4" } });
  expect(screen.getByText(/Delta · À vérifier/).parentElement).toHaveTextContent("L19 absent");
  expect(screen.getByText(/Orme · À vérifier/).parentElement).toHaveTextContent("L19 manquant");
  expect(importEntities).not.toHaveBeenCalled();
  expect(parseImportFileAction).not.toHaveBeenCalled();
});

it("réinitialise les deux volets au changement de société active", () => {
  const { rerender } = render(<PortfolioPractice />);
  fireEvent.click(screen.getByText("Essayer une reprise fictive"));
  fireEvent.change(screen.getByLabelText(/Exemple à vérifier/), { target: { value: "1" } });
  fireEvent.click(screen.getByText("Essayer le portail locataire fictif"));
  fireEvent.click(screen.getByText("Préparer une attestation d’assurance"));
  fireEvent.change(screen.getByLabelText("Attestation fictive"), { target: { value: "2027" } });
  fireEvent.click(screen.getByText("Vérifier la pièce"));
  for (const id of ["autre", "demo"]) {
    society.id = id;
    rerender(<PortfolioPractice />);
    expect(screen.getByLabelText(/Exemple à vérifier/)).toHaveValue("0");
    expect(screen.getByLabelText("Attestation fictive")).toHaveValue("");
    expect(screen.queryByText(/Brouillon/)).toBeNull();
    expect(screen.getByText("Consulter un justificatif")).not.toBeVisible();
  }
});

it.each([
  ["1", "Atlas", "850,25€entrop"],
  ["2", "Delta", "850,25€enmoins"],
  ["3", "Atlas", "0,25€enmoins"],
  ["4", "Delta, Orme", "Letotalmensuelestjuste"],
])("résume les écarts du scénario %s et retire l’alerte après correction", (id, names, message) => {
  render(<PortfolioPractice />);
  fireEvent.click(screen.getByText("Essayer une reprise fictive"));
  fireEvent.change(screen.getByLabelText(/Exemple à vérifier/), { target: { value: id } });
  const title = /^Sociétés? à vérifier ·/;
  expect(screen.getByText(title)).toHaveTextContent(names);
  expect(screen.getByText(title).parentElement?.textContent?.replace(/\s/g, "")).toContain(message);
  fireEvent.click(screen.getByText("Appliquer la correction fictive"));
  expect(screen.queryByText(title)).toBeNull();
  fireEvent.click(screen.getByText("Revoir l’écart initial"));
  expect(screen.getByText(title)).toHaveTextContent(names);
});

it.each([
  ["1", "Starter", "228,00", null],
  ["2", "Starter", "228,00", null],
  ["3", "Pro", "948,00", "Starter · 3 utilisateurs (limite : 2)"],
  ["5", "Pro", "948,00", "Starter · 5 utilisateurs (limite : 2)"],
  ["6", "Enterprise", "2388,00", "Pro · 6 utilisateurs (limite : 5)"],
])("explique le coût sur douze mois pour %s utilisateur(s)", (users, plan, cost, reason) => {
  render(<PortfolioPractice />);
  fireEvent.click(screen.getByText("Essayer une reprise fictive"));
  fireEvent.change(screen.getByLabelText(/Utilisateurs fictifs/), { target: { value: users } });
  expect(screen.getByText(/Simulation ·/)).toHaveTextContent(String(plan));
  expect(screen.getByText(/Sur 12 mois/).textContent?.replace(/\s/g, "")).toContain(cost);
  if (reason) expect(screen.getByText(reason)).toBeVisible();
  else expect(screen.getByText(/première formule/)).toBeVisible();
});

it("masque le budget avant correction et détaille les seuils de la grande reprise", () => {
  render(<PortfolioPractice />);
  fireEvent.click(screen.getByText("Essayer une reprise fictive"));
  fireEvent.change(screen.getByLabelText(/Exemple à vérifier/), { target: { value: "4" } });
  expect(screen.queryByText(/Sur 12 mois/)).toBeNull();
  fireEvent.click(screen.getByText("Appliquer la correction fictive"));
  expect(screen.getByText(/^Starter · 51 lots/)).toHaveTextContent("3 sociétés (limite : 1)");
  expect(screen.getByText("Pro · 51 lots (limite : 50)")).toBeVisible();
  fireEvent.click(screen.getByText("Revoir l’écart initial"));
  expect(screen.queryByText(/Sur 12 mois/)).toBeNull();
});

it.each([
  ["L1", "L2", "en trop"],
  ["L2", "L1", "en moins"],
])("corrige les loyers en commençant par %s et permet une annulation", (first, last, sign) => {
  render(<PortfolioPractice />);
  fireEvent.click(screen.getByText("Essayer une reprise fictive"));
  const scenario = screen.getByLabelText(/Exemple à vérifier/);
  const select = (value: string) => fireEvent.change(scenario, { target: { value } });
  select("5");
  const checkbox = (lot: string) => screen.getByRole("checkbox", { name: new RegExp("Atlas " + lot + " ·") });
  expect(screen.getByText(/deux erreurs de loyer se compensent/)).toBeVisible();
  expect(screen.queryByText(/Simulation ·/)).toBeNull();
  fireEvent.click(checkbox(first));
  expect(screen.getByText(/Écart mensuel global/)).toHaveTextContent("50,00 € " + sign);
  expect(screen.queryByText(/Registre vérifié/)).toBeNull();
  fireEvent.click(checkbox(last));
  expect(screen.getByText(/Registre vérifié/)).toBeVisible();
  expect(screen.getByText(/Simulation · Starter/)).toBeVisible();
  fireEvent.click(checkbox(last));
  expect(screen.queryByText(/Simulation ·/)).toBeNull();
  expect(checkbox(first)).toBeChecked();
  select("1");
  select("5");
  expect(checkbox(first)).not.toBeChecked();
  expect(screen.getByText(/0 sur 2/)).toBeVisible();
});

it.each([["Atlas", "Delta", "en trop"], ["Delta", "Atlas", "en moins"]])(
  "corrige L1 pour %s sans changer L1 pour %s et garde le calcul global", (first, second, sign) => {
    render(<PortfolioPractice />);
    fireEvent.click(screen.getByText("Essayer une reprise fictive"));
    const scenario = screen.getByLabelText(/Exemple à vérifier/);
    const change = (value: string) => fireEvent.change(scenario, { target: { value } });
    change("6");
    const box = (name: string) => screen.getByRole("checkbox", { name: new RegExp(name + " L1 ·") });
    expect(screen.getByText("Orme · Conforme")).toBeVisible();
    expect(screen.getAllByRole("checkbox")).toHaveLength(2);
    fireEvent.click(screen.getByText("Voir seulement les écarts"));
    expect(screen.queryByText("Orme · Conforme")).toBeNull();
    expect(screen.getByText(/2 sur 3 sociétés/)).toBeVisible();
    fireEvent.click(box(first));
    expect(box(first)).toBeChecked();
    expect(box(second)).not.toBeChecked();
    expect(screen.getByText(second + " · À vérifier")).toBeVisible();
    expect(screen.getByText(/1 sur 3 sociétés/)).toBeVisible();
    expect(screen.getByText(/Écart mensuel global/)).toHaveTextContent("25,00 € " + sign);
    expect(screen.queryByText(/Simulation ·/)).toBeNull();
    fireEvent.click(box(second));
    expect(screen.getAllByText(/· Conforme$/)).toHaveLength(3);
    expect(screen.getByText(/Registre vérifié · 51 lots/)).toBeVisible();
    expect(screen.getByText(/Simulation · Enterprise/)).toBeVisible();
    fireEvent.click(box(first));
    expect(box(second)).toBeChecked();
    expect(screen.getByText(first + " · À vérifier")).toBeVisible();
    expect(screen.queryByText(/Simulation ·/)).toBeNull();
    fireEvent.click(screen.getByText("Afficher toutes les sociétés"));
    expect(screen.getByText(second + " · Conforme")).toBeVisible();
    expect(screen.getByText("Orme · Conforme")).toBeVisible();
    fireEvent.click(screen.getByText("Voir seulement les écarts"));
    change("5");
    change("6");
    expect(box(second)).not.toBeChecked();
    expect(screen.getByText("Orme · Conforme")).toBeVisible();
  },
);

it("réinitialise le filtre et les corrections en changeant de société active", () => {
  const { rerender } = render(<PortfolioPractice />);
  const start = () => {
    fireEvent.click(screen.getByText("Essayer une reprise fictive"));
    fireEvent.change(screen.getByLabelText(/Exemple à vérifier/), { target: { value: "6" } });
  };
  start();
  fireEvent.click(screen.getByText("Voir seulement les écarts"));
  fireEvent.click(screen.getByRole("checkbox", { name: /Atlas L1 ·/ }));
  const initial = society.id;
  try {
    society.id = "autre-contexte";
    rerender(<PortfolioPractice />);
    expect(screen.getByLabelText(/Exemple à vérifier/)).toHaveValue("0");
    start();
    expect(screen.getByText("Orme · Conforme")).toBeVisible();
    expect(screen.getByText(/0 sur 2 corrections/)).toBeVisible();
  } finally {
    society.id = initial;
  }
});

function openBudget() {
  render(<PortfolioPractice />);
  fireEvent.click(screen.getByText("Essayer une reprise fictive"));
  fireEvent.click(screen.getByText("Anticiper le budget"));
}
function chooseValue(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(new RegExp(label)), { target: { value } });
}

it("01 distingue les excédents des manques même à écart net nul", () => {
  for (const [index, excess, missing] of [[1, 85025, 0], [2, 0, 85025], [4, 85025, 85025], [5, 5000, 5000], [6, 2500, 2500]]) {
    const { ledger, rows } = exercises[index];
    const report = reconcile(ledger, rows);
    expect(report.reduce((sum, item) => sum + item.excess, 0)).toBe(excess);
    expect(report.reduce((sum, item) => sum + item.missing, 0)).toBe(missing);
  }
});

it("02 annule en ordre inverse et masque le budget à la première annulation", () => {
  openBudget();
  chooseValue("Exemple à vérifier", "6");
  const [atlas, delta] = screen.getAllByRole("checkbox");
  const undo = screen.getByText("Annuler la dernière correction");
  expect(undo).toBeDisabled();
  fireEvent.click(delta);
  fireEvent.click(atlas);
  expect(screen.getByText("Anticiper le budget")).toBeVisible();
  fireEvent.click(undo);
  expect(atlas).not.toBeChecked();
  expect(delta).toBeChecked();
  expect(screen.queryByText("Anticiper le budget")).toBeNull();
  fireEvent.click(undo);
  expect(delta).not.toBeChecked();
  expect(undo).toBeDisabled();
});

it("03 recalcule les places restantes lors du changement de formule", () => {
  openBudget();
  expect(screen.getByText(/^Lots ·/)).toHaveTextContent("Lots · 0Sociétés · 0Utilisateurs · 0");
  chooseValue("Utilisateurs fictifs", "3");
  expect(screen.getByText(/^Lots ·/)).toHaveTextContent("Lots · 30Sociétés · 2Utilisateurs · 2");
  chooseValue("Utilisateurs fictifs", "6");
  expect(screen.getByText(/^Lots ·/)).toHaveTextContent("Lots · sans plafond");
});

it.each([["0", "Starter", "Coût inchangé."], ["30", "Pro", "720,00 €"], ["31", "Enterprise", "2 160,00 €"]])(
  "04 projette %s lots supplémentaires sans modifier le registre", (extra, name, difference) => {
    openBudget();
    chooseValue("Lots supplémentaires", extra);
    expect(screen.getByText(/^Projection pour/)).toHaveTextContent(name);
    expect(screen.getByText(/^(Hausse sur|Coût inchangé)/)).toHaveTextContent(difference);
    expect(screen.getByText(/Registre vérifié · 20 lots/)).toBeVisible();
    expect(screen.getByText(/Simulation · Starter/)).toBeVisible();
  },
);

it("05 compare la projection au budget et réinitialise en changeant d’exercice", () => {
  openBudget();
  chooseValue("Lots supplémentaires", "1");
  chooseValue("Budget mensuel HT", "50");
  expect(screen.getByText(/^Dépassement/)).toHaveTextContent("29,00 €");
  chooseValue("Budget mensuel HT", "79");
  expect(screen.getByText("Budget atteint exactement.")).toBeVisible();
  chooseValue("Budget mensuel HT", "100");
  expect(screen.getByText(/^Marge/)).toHaveTextContent("21,00 €");
  chooseValue("Exemple à vérifier", "1");
  chooseValue("Exemple à vérifier", "0");
  expect(screen.getByLabelText(/Budget mensuel HT/)).toHaveValue("0");
  expect(screen.getByLabelText(/Lots supplémentaires/)).toHaveValue("0");
});

function openLotReview(id: string) {
  render(<PortfolioPractice />);
  fireEvent.click(screen.getByText("Essayer une reprise fictive"));
  chooseValue("Exemple à vérifier", id);
  fireEvent.click(screen.getByText("Comparer les lots au registre"));
}

it("11 bloque le doublon qui masque une absence à nombre et total identiques", () => {
  openLotReview("7");
  const [atlas] = reconcile(exercises[7].ledger, exercises[7].rows);
  expect(atlas.count).toBe(atlas.target);
  expect(atlas.delta).toBe(0);
  expect(atlas.ok).toBe(false);
  expect(screen.getByText(/L1 en doublon/)).toBeVisible();
  expect(screen.getByText(/L2 manquant/)).toBeVisible();
  expect(screen.queryByText(/Simulation ·/)).toBeNull();
});

it("12 compare les lignes reçues à la valeur du lot attendu", () => {
  openLotReview("7");
  expect(screen.getByText(/^Lignes reçues/)).toHaveTextContent("850,25 € + 850,25 €");
  chooseValue("Lot à examiner", "L2 (Atlas)");
  expect(screen.getByText(/^Lignes reçues/)).toHaveTextContent("aucune");
  expect(screen.getByText(/^Montant attendu/)).toHaveTextContent("850,25 €");
});

it("13 filtre les anomalies par société et actualise la liste après correction", () => {
  openLotReview("4");
  fireEvent.click(screen.getByText("Lots en anomalie"));
  expect(screen.getByText("2 lots proposés")).toBeVisible();
  chooseValue("Lot à examiner", "L19 (Delta)");
  expect(screen.getByText(/^Montant attendu/)).toHaveTextContent("hors registre");
  chooseValue("Lot à examiner", "L19 (Orme)");
  expect(screen.getByText(/^Lignes reçues/)).toHaveTextContent("aucune");
  fireEvent.click(screen.getByText("Appliquer la correction fictive"));
  expect(screen.getByText("Aucune anomalie restante.")).toBeVisible();
  fireEvent.click(screen.getByText("Tous les lots"));
  expect(screen.getByText("51 lots proposés")).toBeVisible();
});

it("14 rétablit les annulations puis abandonne la suite lors d’un choix différent", () => {
  openLotReview("6");
  const [atlas, delta] = screen.getAllByRole("checkbox");
  const undo = screen.getByText("Annuler la dernière correction");
  const redo = screen.getByText("Rétablir la correction");
  for (const control of [atlas, delta, undo, undo, redo]) fireEvent.click(control);
  expect(atlas).toBeChecked();
  expect(delta).not.toBeChecked();
  fireEvent.click(redo);
  expect(screen.getByText(/Registre vérifié/)).toBeVisible();
  fireEvent.click(undo);
  fireEvent.click(atlas);
  expect(redo).toBeDisabled();
  expect(screen.queryByText(/Simulation ·/)).toBeNull();
});

it("15 projette les seuils de sociétés et utilisateurs sans changer la formule de départ", () => {
  openBudget();
  for (const label of ["Sociétés supplémentaires", "Utilisateurs supplémentaires"]) {
    chooseValue(label, "1");
    expect(screen.getByText(/^Projection pour/)).toHaveTextContent("Pro à");
    chooseValue(label, "0");
  }
  chooseValue("Sociétés supplémentaires", "3");
  expect(screen.getByText(/^Projection pour/)).toHaveTextContent("Enterprise à");
  expect(screen.getByText(/Simulation · Starter/)).toBeVisible();
});

it.each([["1", "948,00"], ["7", "588,00"], ["12", "288,00"]])(
  "16 calcule les douze mois avec changement au mois %s", (month, total) => {
    openBudget();
    chooseValue("Lots supplémentaires", "1");
    chooseValue("Premier mois du changement", month);
    expect(screen.getByText(/^Coût des 12 mois/)).toHaveTextContent(total + " €");
  },
);

it("17 compare un repère temporaire puis le supprime au changement de scénario", () => {
  openBudget();
  fireEvent.click(screen.getByText("Garder pour comparer"));
  chooseValue("Lots supplémentaires", "1");
  chooseValue("Premier mois du changement", "7");
  expect(screen.getByText(/de plus que le repère/)).toHaveTextContent("360,00 €");
  fireEvent.click(screen.getByText("Effacer le repère"));
  fireEvent.click(screen.getByText("Garder pour comparer"));
  chooseValue("Lots supplémentaires", "0");
  expect(screen.getByText(/de moins que le repère/)).toHaveTextContent("360,00 €");
  chooseValue("Exemple à vérifier", "1");
  expect(screen.queryByText(/Repère temporaire/)).toBeNull();
});

it("21 limite la comparaison à une société sans masquer les erreurs du registre", () => {
  openLotReview("6");
  chooseValue("Société à examiner", "Orme");
  expect(screen.getByText("19 lots proposés")).toBeVisible();
  fireEvent.click(screen.getByText("Lots en anomalie"));
  expect(screen.getByText("Aucune anomalie dans cette société.")).toBeVisible();
  expect(screen.getByText(/Sociétés à vérifier · Atlas, Delta/)).toBeVisible();
  expect(screen.queryByText(/Simulation ·/)).toBeNull();
});

it("22 passe directement à l’anomalie suivante puis revient à la première", () => {
  openLotReview("4");
  const next = screen.getByText("Anomalie suivante");
  const lot = screen.getByLabelText("Lot à examiner");
  for (const name of ["L19 (Delta)", "L19 (Orme)", "L19 (Delta)"]) {
    fireEvent.click(next);
    expect(lot).toHaveValue(name);
    expect(lot).toHaveFocus();
  }
  fireEvent.click(screen.getByText("Appliquer la correction fictive"));
  expect(next).toBeDisabled();
});

it.each([["L1 (Atlas)", "850,25 € en trop"], ["L2 (Atlas)", "850,25 € en moins"], ["L3 (Atlas)", "0,00 €"]])(
  "23 calcule l’écart de %s sur toutes les lignes", (lot, expected) => {
    openLotReview("7");
    chooseValue("Lot à examiner", lot);
    expect(screen.getByText(/^Écart du lot/)).toHaveTextContent(expected);
  },
);

it("24 retrace la correction et retire le bilan en cas de retour initial", () => {
  openLotReview("7");
  fireEvent.click(screen.getByText("Appliquer la correction fictive"));
  fireEvent.click(screen.getByText("Avant et après correction (2)"));
  expect(screen.getByText("L1 (Atlas)", { selector: "strong" }).parentElement).toHaveTextContent("Avant · 850,25 € + 850,25 €");
  expect(screen.getByText("L2 (Atlas)", { selector: "strong" }).parentElement).toHaveTextContent("Avant · aucune ligne");
  fireEvent.click(screen.getByText("Revoir l’écart initial"));
  expect(screen.queryByText(/Avant et après correction/)).toBeNull();
});

it("25 ventile un changement en cours de trimestre sur les quatre périodes", () => {
  openBudget();
  chooseValue("Lots supplémentaires", "1");
  chooseValue("Premier mois du changement", "5");
  fireEvent.click(screen.getByText("Dépenses par trimestre"));
  ["57,00", "177,00", "237,00", "237,00"].forEach((value, i) => {
    expect(screen.getByText(new RegExp("^T" + (i + 1) + " ·"))).toHaveTextContent(value + " €");
  });
  expect(screen.getByText(/^Coût des 12 mois/)).toHaveTextContent("708,00 €");
});

it("26 distingue plafond mensuel dépassé et marge annuelle", () => {
  openBudget();
  chooseValue("Lots supplémentaires", "1");
  chooseValue("Premier mois du changement", "7");
  chooseValue("Budget mensuel HT", "50");
  expect(screen.getByText(/^Plafond dépassé/)).toHaveTextContent("mois 7 · 6 mois sur 12");
  expect(screen.getByText(/^Sur l’année/)).toHaveTextContent("12,00 € HT disponibles");
  chooseValue("Budget mensuel HT", "79");
  expect(screen.getByText("Aucun mois au-dessus du plafond.")).toBeVisible();
  chooseValue("Budget mensuel HT", "0");
  expect(screen.queryByText(/^Sur l’année/)).toBeNull();
});

it("27 reprend les six paramètres d’une hypothèse mémorisée", () => {
  openBudget();
  const values = [["Utilisateurs fictifs", "3"], ["Lots supplémentaires", "10"], ["Utilisateurs supplémentaires", "2"],
    ["Sociétés supplémentaires", "1"], ["Premier mois du changement", "5"], ["Budget mensuel HT", "100"]];
  for (const [label, value] of values) chooseValue(label, value);
  fireEvent.click(screen.getByText("Garder pour comparer"));
  for (const [label] of values) chooseValue(label, label === "Budget mensuel HT" ? "19" : label === "Sociétés supplémentaires" ? "0" : "1");
  fireEvent.click(screen.getByText("Reprendre le repère"));
  for (const [label, value] of values) expect(screen.getByLabelText(new RegExp(label))).toHaveValue(value);
  expect(screen.getByText("Même coût sur 12 mois.")).toBeVisible();
});

it("24 conserve les deux côtés du transfert de L19 dans le bilan", () => {
  openLotReview("4");
  fireEvent.click(screen.getByText("Appliquer la correction fictive"));
  fireEvent.click(screen.getByText("Avant et après correction (2)"));
  const line = (name: string) => screen.getByText(name, { selector: "strong" }).parentElement;
  expect(line("L19 (Delta)")).toHaveTextContent("Avant · 850,25 €Après · aucune ligne");
  expect(line("L19 (Orme)")).toHaveTextContent("Avant · aucune ligneAprès · 850,25 €");
  chooseValue("Société à examiner", "Delta");
  expect(screen.getByText("Avant et après correction (1)")).toBeVisible();
  expect(line("L19 (Delta)")).toBeVisible();
  expect(screen.queryByText("L19 (Orme)", { selector: "strong" })).toBeNull();
});

it.each(["012", "021", "102", "120", "201", "210"])("31 corrige les trois anomalies dans l’ordre %s", order => {
  openLotReview("8");
  const boxes = screen.getAllByRole("checkbox");
  expect(boxes).toHaveLength(3);
  for (const digit of order) {
    expect(screen.queryByText(/Simulation ·/)).toBeNull();
    fireEvent.click(boxes[Number(digit)]);
  }
  expect(screen.getByText(/Registre vérifié · 32 lots/)).toBeVisible();
  expect(screen.getByText(/Simulation · Pro/)).toBeVisible();
  fireEvent.click(screen.getByText("Annuler la dernière correction"));
  expect(screen.queryByText(/Simulation ·/)).toBeNull();
  fireEvent.click(screen.getByText("Rétablir la correction"));
  expect(screen.getByText(/Registre vérifié · 32 lots/)).toBeVisible();
});

it("32 conserve les numéros de ligne initiaux après correction", () => {
  openLotReview("8");
  chooseValue("Lot à examiner", "L2 (Atlas)");
  expect(screen.getByText(/^Lignes d’origine/)).toHaveTextContent("2, 32");
  fireEvent.click(screen.getByRole("checkbox", { name: /Atlas L2 ·/ }));
  expect(screen.getByText(/^Lignes d’origine/)).toHaveTextContent("2, 32");
  chooseValue("Lot à examiner", "L12 (Delta)");
  expect(screen.getByText(/^Lignes d’origine/)).toHaveTextContent("aucune");
});

it("33 ordonne par écart absolu et parcourt les anomalies dans cet ordre", () => {
  openLotReview("8");
  chooseValue("Ordre des lots", "gap");
  const lot = screen.getByLabelText("Lot à examiner");
  expect(lot).toHaveValue("L2 (Atlas)");
  fireEvent.click(screen.getByText("Anomalie suivante"));
  expect(lot).toHaveValue("L12 (Delta)");
  fireEvent.click(screen.getByText("Anomalie suivante"));
  expect(lot).toHaveValue("L1 (Atlas)");
});

it("34 recalcule les lots en anomalie sans compter deux fois une ligne", () => {
  openLotReview("8");
  const status = () => screen.getByText(/^Contrôle global/);
  expect(status()).toHaveTextContent("3 lots en anomalie · 0/2 sociétés conformes");
  fireEvent.click(screen.getByRole("checkbox", { name: /Delta L12 ·/ }));
  expect(status()).toHaveTextContent("2 lots en anomalie · 1/2 sociétés conformes");
});

function openCalendar() {
  openBudget();
  chooseValue("Lots supplémentaires", "1");
  fireEvent.click(screen.getByText("Comparer les dates de changement"));
}

it("35 compare les douze dates avec les mêmes paramètres", () => {
  openCalendar();
  expect(screen.getByText("Mois 1 (choisi)").parentElement).toHaveTextContent("948,00 €");
  expect(screen.getByText("Mois 12", { selector: "span" }).parentElement).toHaveTextContent("288,00 €");
});

it("36 propose le premier mois compatible uniquement si le budget le permet", () => {
  openCalendar();
  chooseValue("Budget mensuel HT", "19");
  expect(screen.getByText(/Aucun changement dans/)).toBeVisible();
  chooseValue("Budget mensuel HT", "50");
  fireEvent.click(screen.getByText("Choisir le mois 7"));
  expect(screen.getByText(/^Coût des 12 mois/)).toHaveTextContent("588,00 €");
  expect(screen.getByText(/^Plafond dépassé/)).toBeVisible();
});

it("37 réinitialise la projection sans effacer le repère ni les utilisateurs actuels", () => {
  openCalendar();
  chooseValue("Utilisateurs fictifs", "3");
  chooseValue("Budget mensuel HT", "100");
  fireEvent.click(screen.getByText("Garder pour comparer"));
  fireEvent.click(screen.getByText("Réinitialiser la projection"));
  expect(screen.getByLabelText(/Utilisateurs fictifs/)).toHaveValue("3");
  expect(screen.getByLabelText(/Lots supplémentaires/)).toHaveValue("0");
  expect(screen.getByLabelText(/Budget mensuel HT/)).toHaveValue("0");
  fireEvent.click(screen.getByText("Reprendre le repère"));
  expect(screen.getByLabelText(/Lots supplémentaires/)).toHaveValue("1");
});

function openStorage() {
  render(<PortfolioPractice />);
  fireEvent.click(screen.getByText("Simuler le stockage des documents"));
}
const sample = { used: 1900, size: 5, files: 20, reserve: 0, monthly: 0 };

it("41 sépare les hypothèses par société et réinitialise seulement la sélection", () => {
  openStorage();
  chooseValue("Espace déjà utilisé", "1950");
  chooseValue("Société du scénario", "1");
  expect(screen.getByLabelText(/Espace déjà utilisé/)).toHaveValue("1000");
  chooseValue("Espace déjà utilisé", "1800");
  fireEvent.click(screen.getByText("Réinitialiser Delta"));
  expect(screen.getByLabelText(/Espace déjà utilisé/)).toHaveValue("1000");
  chooseValue("Société du scénario", "0");
  expect(screen.getByLabelText(/Espace déjà utilisé/)).toHaveValue("1950");
});

it.each([[19, 5], [20, 0], [21, -5]])("42 calcule la place après ajout de %i fichiers", (files, remaining) => {
  const result = storageEstimate({ ...sample, files });
  expect(result.remaining).toBe(remaining);
  expect(result.overflow).toBe(remaining < 0 ? 0 : null);
});

it("43 limite le lot au nombre entier qui tient, même hors liste initiale", () => {
  openStorage();
  chooseValue("Espace déjà utilisé", "1950");
  chooseValue("Réserve pour versions", "20");
  fireEvent.click(screen.getByText("Limiter à 8 fichiers"));
  expect(screen.getByLabelText(/Fichiers à ajouter/)).toHaveValue("8");
  expect(screen.getByText(/^Espace libre après/)).toHaveTextContent("2 Mo");
});

it("44 ne compte les versions que sur les nouveaux fichiers et garde les décimales", () => {
  const result = storageEstimate({ ...sample, size: 1, reserve: 10, files: 1, monthly: 1 });
  expect(result).toMatchObject({ batch: 1.1, margin: 0.1, remaining: 98.9, afterYear: 85.7 });
});

it.each([[0, null], [1, null], [2, 11], [20, 2], [21, 1]])("45 distingue saturation et dépassement pour %i ajouts mensuels", (monthly, overflow) => {
  expect(storageEstimate({ ...sample, files: 0, monthly }).overflow).toBe(overflow);
});

it("46 trouve le rythme maximal sans dépassement sur douze mois", () => {
  for (const reserve of [0, 10, 20, 30, 50]) {
    const scenario = { ...sample, used: 1000, files: 5, reserve };
    const { sustainable } = storageEstimate(scenario);
    expect(storageEstimate({ ...scenario, monthly: sustainable }).afterYear).toBeGreaterThanOrEqual(0);
    expect(storageEstimate({ ...scenario, monthly: sustainable + 1 }).afterYear).toBeLessThan(0);
  }
});

it("47 compare les sociétés sans partager le solde et oublie le scénario quand le contexte change", () => {
  const { rerender } = render(<PortfolioPractice />);
  fireEvent.click(screen.getByText("Simuler le stockage des documents"));
  chooseValue("Espace déjà utilisé", "2000");
  expect(screen.getByText(/^Stockage Atlas/)).toHaveTextContent("ajout trop volumineux");
  expect(screen.getByText(/^Stockage Delta/)).toHaveTextContent("capacité suffisante");
  const previous = society.id;
  try {
    society.id = "test-stockage";
    rerender(<PortfolioPractice />);
    expect(screen.getByLabelText(/Espace déjà utilisé/)).toHaveValue("1000");
  } finally { society.id = previous; }
});

it("48 bloque deux lignes fractionnées de somme juste et les regroupe sans changer le total", () => {
  openLotReview("9");
  expect(screen.getByText(/Montant réparti/)).toBeVisible();
  expect(screen.getByText(/^Écart du lot/)).toHaveTextContent("0,00 €");
  expect(screen.queryByText(/Simulation ·/)).toBeNull();
  fireEvent.click(screen.getByRole("checkbox", { name: /Regrouper/ }));
  expect(screen.getByText(/Registre vérifié · 20 lots/)).toBeVisible();
  expect(screen.getByText(/^Lignes reçues/)).toHaveTextContent("850,25 €");
});

it.each([["missing", "L12 (Delta)"], ["duplicate", "L2 (Atlas)"], ["rent", "L1 (Atlas)"]])(
  "49 filtre la reprise mixte par nature %s", (kind, lot) => {
    openLotReview("8");
    fireEvent.click(screen.getByText("Lots en anomalie"));
    chooseValue("Type d’anomalie", kind);
    expect(screen.getByLabelText("Lot à examiner")).toHaveValue(lot);
    expect(screen.getByText("Anomalie suivante")).toBeDisabled();
  },
);

it("50 rejoint la bonne correction sans la valider", () => {
  openLotReview("6");
  chooseValue("Lot à examiner", "L1 (Delta)");
  fireEvent.click(screen.getByText("Aller à la correction"));
  const box = screen.getByRole("checkbox", { name: /Delta L1/ });
  expect(box).toHaveFocus();
  expect(box).not.toBeChecked();
  fireEvent.click(box);
  expect(screen.queryByText("Aller à la correction")).toBeNull();
});

function lookup(id = "8") {
  openLotReview(id);
  fireEvent.click(screen.getByText("Rechercher dans le registre"));
}
it("221 trouve L1 dans chaque société sans retenir L10 ou L11", () => {
  lookup("6");
  chooseValue("Référence exacte du lot", " l1 ");
  expect(screen.getByText("3 lots proposés")).toBeVisible();
  expect(screen.getByText(/^Sur la sélection/)).toHaveTextContent("2 à vérifier sur 3");
  chooseValue("Société à examiner", "Delta");
  expect(screen.getByLabelText("Lot à examiner")).toHaveValue("L1 (Delta)");
});
it.each(["2", "32"])("222 retrouve la ligne %s du doublon même après correction", line => {
  lookup();
  chooseValue("Ligne du fichier initial", line);
  expect(screen.getByLabelText("Lot à examiner")).toHaveValue("L2 (Atlas)");
  fireEvent.click(screen.getByRole("checkbox", { name: /Atlas L2 ·/ }));
  expect(screen.getByText(/^Lignes d’origine/)).toHaveTextContent("2, 32");
  expect(screen.getByText(/^Sur la sélection/)).toHaveTextContent("0 à vérifier sur 1");
});
it("223 distingue les sens et le lot manquant", () => {
  lookup();
  chooseValue("Sens de l’écart", "more");
  expect(screen.getByLabelText("Lot à examiner")).toHaveValue("L2 (Atlas)");
  chooseValue("Sens de l’écart", "less");
  expect(screen.getByText("2 lots proposés")).toBeVisible();
  fireEvent.click(screen.getByText("Lots en anomalie"));
  chooseValue("Type d’anomalie", "missing");
  expect(screen.getByLabelText("Lot à examiner")).toHaveValue("L12 (Delta)");
});
it("224 isole les lignes fractionnées de montant exact", () => {
  lookup("9");
  chooseValue("Sens de l’écart", "balanced");
  expect(screen.getByText("1 lot proposé")).toBeVisible();
  expect(screen.getByText(/^Lignes d’origine/)).toHaveTextContent("1, 2");
});
it("225–227 distingue les deux cumuls et la compensation partielle", () => {
  lookup();
  expect(screen.getByText(/^Excédent cumulé/)).toHaveTextContent("850,25 €");
  expect(screen.getByText(/^Manque cumulé/)).toHaveTextContent("850,50 €");
  expect(screen.getByText(/^Les écarts se compensent/)).toHaveTextContent("en partie. Montant compensé · 850,25 €");
  chooseValue("Société à examiner", "Delta");
  expect(screen.getByText(/^Excédent cumulé/)).toHaveTextContent("0,00 €");
  expect(screen.queryByText(/^Les écarts se compensent/)).toBeNull();
});
it("228 revient à la dernière anomalie dans l’ordre trié et conserve le focus", () => {
  lookup();
  chooseValue("Ordre des lots", "gap");
  fireEvent.click(screen.getByText("Anomalie précédente"));
  expect(screen.getByLabelText("Lot à examiner")).toHaveValue("L1 (Atlas)");
  expect(screen.getByLabelText("Lot à examiner")).toHaveFocus();
  fireEvent.click(screen.getByText("Anomalie suivante"));
  expect(screen.getByLabelText("Lot à examiner")).toHaveValue("L2 (Atlas)");
});
it("229–230 ne confond pas absence de résultat et conformité, conserve les corrections", () => {
  lookup();
  const box = screen.getByRole("checkbox", { name: /Atlas L2 ·/ });
  fireEvent.click(box);
  chooseValue("Référence exacte du lot", "L999");
  expect(screen.getByText(/Aucun lot pour cette sélection/)).toBeVisible();
  fireEvent.click(screen.getByText("Réinitialiser la vue des lots"));
  expect(screen.getByLabelText("Référence exacte du lot")).toHaveFocus();
  expect(screen.getByText("32 lots proposés")).toBeVisible();
  expect(box).toBeChecked();
});

function openTarget() {
  openStorage();
  fireEvent.click(screen.getByText("Préserver de l’espace libre"));
}

it.each([1, 3, 6, 12, 18, 24])("241–242 sépare marge et capacité à %i mois", months => {
  const scenario = { ...sample, files: 0, monthly: 1 };
  const estimate = storageTarget(scenario, { months, buffer: 50 });
  expect(estimate.firstBreach).toBe(months > 10 ? 11 : null);
  expect(estimate.end).toBe(50 - months * 5);
});

it("243–244 inclut les versions des ajouts initiaux et mensuels au dixième", () => {
  openTarget();
  chooseValue("Durée de stockage simulée", "3");
  chooseValue("Fichiers à ajouter", "1");
  chooseValue("Taille moyenne en Mo", "1");
  chooseValue("Réserve pour versions", "10");
  chooseValue("Nouveaux fichiers par mois", "1");
  expect(screen.getByText(/^Ajouts mensuels avec/)).toHaveTextContent("1,1 Mo");
  expect(screen.getByText(/^Versions sur toute/)).toHaveTextContent("0,4 Mo");
  expect(screen.getByText(/^Libre en plus/)).toHaveTextContent("895,6 Mo");
});

it("245 distingue égalité, dépassement et absence de nouveaux fichiers", () => {
  const target = { months: 12, buffer: 50 };
  expect(storageTarget({ ...sample, files: 10 }, target)).toMatchObject({ firstBreach: null, end: 0 });
  expect(storageTarget({ ...sample, files: 11 }, target)).toMatchObject({ firstBreach: 0, end: -5 });
  expect(storageTarget({ ...sample, files: 10, monthly: 1 }, target)).toMatchObject({ firstBreach: 1, end: -60 });
});

it("246–247 applique le rythme entier sûr et annule séparément par société", () => {
  openTarget();
  chooseValue("Durée de stockage simulée", "24");
  fireEvent.click(screen.getByText("Ramener les ajouts à 7 fichiers par mois"));
  expect(screen.getByLabelText(/Nouveaux fichiers par mois/)).toHaveValue("7");
  expect(screen.getByText(/^Libre en plus/)).toHaveTextContent("10 Mo");
  chooseValue("Société du scénario", "1");
  expect(screen.queryByText(/Annuler le dernier/)).toBeNull();
  expect(screen.getByLabelText(/Durée de stockage/)).toHaveValue("12");
  chooseValue("Société du scénario", "0");
  fireEvent.click(screen.getByText("Annuler le dernier ajustement · Atlas"));
  expect(screen.getByLabelText(/Nouveaux fichiers par mois/)).toHaveValue("10");
});

it("248 réduit uniquement le lot initial à rythme constant", () => {
  openTarget();
  chooseValue("Fichiers à ajouter", "100");
  fireEvent.click(screen.getByText("Réduire le lot initial à 60 fichiers"));
  expect(screen.getByText(/^Libre en plus/)).toHaveTextContent("0 Mo");
  expect(screen.getByLabelText(/Nouveaux fichiers par mois/)).toHaveValue("10");
});

it("249 distingue une réserve impossible et un double ajustement", () => {
  openTarget();
  chooseValue("Espace déjà utilisé", "1900");
  expect(screen.getByText(/Réduisez à la fois/)).toBeVisible();
  chooseValue("Espace déjà utilisé", "1950");
  expect(screen.getByText(/L’espace déjà utilisé empêche/)).toBeVisible();
  expect(screen.queryByText(/Ramener les ajouts/)).toBeNull();
});

it("250 remet à zéro uniquement la cible choisie", () => {
  openTarget();
  chooseValue("Espace à garder libre", "500");
  chooseValue("Société du scénario", "1");
  chooseValue("Espace à garder libre", "200");
  fireEvent.click(screen.getByText("Réinitialiser Delta"));
  expect(screen.getByLabelText(/Espace à garder/)).toHaveValue("100");
  chooseValue("Société du scénario", "0");
  expect(screen.getByLabelText(/Espace à garder/)).toHaveValue("500");
});

function monthlyView(month = "7") {
  openBudget();
  fireEvent.click(screen.getByText("Garder pour comparer"));
  chooseValue("Lots supplémentaires", "1");
  chooseValue("Premier mois du changement", month);
  chooseValue("Budget mensuel HT", "50");
  const title = screen.getByText("Suivre le budget mois par mois");
  fireEvent.click(title);
  return within(title.closest("details")!);
}

it("251–252 conserve le cumul chronologique sur un trimestre filtré", () => {
  const panel = monthlyView();
  chooseValue("Période à afficher", "3");
  const rows = panel.getAllByRole("listitem");
  expect(rows).toHaveLength(3);
  expect(rows[0]).toHaveTextContent("Mois 7 · Pro à 79,00 €");
  expect(rows[0]).toHaveTextContent("Cumul · 193,00 €");
  expect(rows[2]).toHaveTextContent("Cumul · 351,00 €");
});

it("253–254 sépare le plafond mensuel du budget cumulé", () => {
  const panel = monthlyView();
  expect(panel.getByText(/Le budget cumulé reste/)).toBeVisible();
  expect(panel.getByText(/Total des dépassements sans compensation/)).toHaveTextContent("174,00 €");
  chooseValue("Premier mois du changement", "5");
  expect(panel.getByText(/Premier dépassement du budget cumulé/)).toHaveTextContent("mois 9");
  expect(panel.getAllByText(/Disponible ce mois/)).toHaveLength(4);
});

it("255–256 rapproche les mois en dépassement et le sous-total", () => {
  const panel = monthlyView();
  fireEvent.click(panel.getByText("Mois au-dessus du plafond"));
  expect(panel.getByText(/Sélection de 6/)).toHaveTextContent("474,00 €");
  chooseValue("Budget mensuel HT", "79");
  expect(panel.getByText(/Aucun mois pour ces filtres/)).toBeVisible();
  fireEvent.click(panel.getByText("Effacer les filtres mensuels"));
  expect(panel.getAllByText("Plafond mensuel atteint")).toHaveLength(6);
  expect(panel.getByText(/Sélection de 12/)).toHaveTextContent("588,00 €");
});

it("257–258 compare seulement les mois modifiés au repère et conserve le repère initial", () => {
  const panel = monthlyView();
  fireEvent.click(panel.getByText("Mois différents du repère"));
  expect(panel.getByText(/^Écart de la sélection/)).toHaveTextContent("Hausse de 360,00 €");
  chooseValue("Période à afficher", "4");
  expect(panel.getByText(/^Écart de la sélection/)).toHaveTextContent("Hausse de 180,00 €");
  fireEvent.click(screen.getByText("Effacer le repère"));
  expect(screen.queryByText(/Mois différents du repère/)).toBeNull();
  expect(screen.getByText(/^Coût des 12 mois/)).toHaveTextContent("588,00 €");
});

it("259–260 trie sans altérer les cumuls et rétablit les douze mois", () => {
  const panel = monthlyView();
  fireEvent.click(panel.getByText("Mois les plus chers en premier"));
  expect(panel.getAllByRole("listitem")[0]).toHaveTextContent("Mois 7 · Pro à 79,00 €Cumul · 193,00 €");
  fireEvent.click(panel.getByText("Effacer les filtres mensuels"));
  expect(panel.getAllByRole("listitem")[0]).toHaveTextContent("Mois 1 · Starter");
  expect(screen.getByLabelText(/Premier mois du changement/)).toHaveValue("7");
});

it("vérifie les deux ajustements au fichier près sur 9 720 combinaisons", () => {
  let checked = 0;
  for (const used of [0, 1000, 1950, 2000])
  for (const files of [0, 1, 100])
  for (const monthly of [0, 5, 50])
  for (const size of [1, 5, 100])
  for (const reserve of [0, 10, 20, 30, 50])
  for (const months of [1, 3, 6, 12, 18, 24])
  for (const buffer of [0, 50, 500]) {
    const scenario = { used, files, monthly, size, reserve };
    const result = storageTarget(scenario, { months, buffer });
    // Vérification indépendante en centièmes de Mo.
    const fits = (batch: number, pace: number) =>
      (batch + pace * months) * size * (100 + reserve) <= (2000 - used - buffer) * 100;
    const a = result.maxInitial;
    const b = result.maxMonthly;
    if ((a === null ? fits(0, monthly) : !fits(a, monthly) || fits(a + 1, monthly)) ||
        (b === null ? fits(files, 0) : !fits(files, b) || fits(files, b + 1)) ||
        (result.firstBreach === null) !== fits(files, monthly)) {
      throw new Error(JSON.stringify({ scenario, months, buffer, result }));
    }
    checked++;
  }
  expect(checked).toBe(9720);
});

function preview(id: string) {
  openLotReview(id);
  const title = screen.getByText("Prévisualiser les corrections");
  fireEvent.click(title);
  return within(title.closest("details")!);
}
const previewLot = (company: string, lot: string) =>
  chooseValue("Hypothèse à prévisualiser", JSON.stringify([company, lot]));

it("271–272 prévisualise tout puis une seule correction au centime sans l’appliquer", () => {
  const panel = preview("8");
  expect(panel.getByText(/^Lots à vérifier sur/)).toHaveTextContent("3 → 0");
  expect(panel.getByText(/^Variation mensuelle/)).toHaveTextContent("+0,25 €");
  previewLot("Delta", "L12");
  expect(panel.getByText(/^Lots à vérifier sur/)).toHaveTextContent("3 → 2");
  expect(panel.getByText(/^Variation mensuelle/)).toHaveTextContent("+850,25 €");
  expect(screen.getByText("0 sur 3 corrections appliquées")).toBeVisible();
  expect(screen.queryByText(/Registre vérifié/)).toBeNull();
  expect(importEntities).not.toHaveBeenCalled();
  expect(parseImportFileAction).not.toHaveBeenCalled();
});

it("273–274 calcule le retrait et le retour initial sans modifier la pile", () => {
  const panel = preview("8");
  fireEvent.click(screen.getByRole("checkbox", { name: /Atlas L1 ·/ }));
  fireEvent.click(screen.getByRole("checkbox", { name: /Delta L12 ·/ }));
  previewLot("Atlas", "L1");
  expect(panel.getByText(/^Variation mensuelle/)).toHaveTextContent("-0,25 €");
  chooseValue("Hypothèse à prévisualiser", "original");
  expect(panel.getByText(/^Lots à vérifier sur/)).toHaveTextContent("1 → 3");
  expect(panel.getByText(/^Variation mensuelle/)).toHaveTextContent("-850,50 €");
  fireEvent.click(screen.getByText("Annuler la dernière correction"));
  expect(panel.getByText(/^Variation mensuelle/)).toHaveTextContent("-0,25 €");
});

it("275–276 détecte les transferts entre sociétés et masque uniquement celles qui ne changent pas", () => {
  const panel = preview("4");
  expect(panel.getByText(/Des variations entre sociétés/)).toBeVisible();
  expect(panel.getByText(/^Aperçu Delta/).parentElement).toHaveTextContent("-850,25 €");
  expect(panel.getByText(/^Aperçu Orme/).parentElement).toHaveTextContent("+850,25 €");
  fireEvent.click(panel.getByText("Masquer les sociétés inchangées"));
  expect(panel.queryByText(/^Aperçu Atlas/)).toBeNull();
  expect(panel.getByText(/^Variation mensuelle/)).toHaveTextContent("0,00 €");
});

it.each([["9", "21 → 20"], ["7", "20 → 20"], ["5", "20 → 20"]])("277–278 repère le contenu modifié à total égal pour %s", (id, count) => {
  const panel = preview(id);
  expect(panel.getByText(/^Nombre de lignes/)).toHaveTextContent(count);
  expect(panel.getByText(/^Le contenu change/)).toBeVisible();
  expect(panel.getByText(/^Loyers mensuels/)).toHaveTextContent("17 005,00 € → 17 005,00 €");
});

it("279 rejoint la bonne société sans cocher et 280 recalcule sans conserver le choix au changement", () => {
  const panel = preview("6");
  previewLot("Delta", "L1");
  fireEvent.click(panel.getByText("Rejoindre la case sans la modifier"));
  const box = screen.getByRole("checkbox", { name: /Delta L1 ·/ });
  expect(box).toHaveFocus();
  expect(box).not.toBeChecked();
  fireEvent.click(box);
  expect(panel.getByText(/^Lots à vérifier sur/)).toHaveTextContent("1 → 2");
  chooseValue("Exemple à vérifier", "1");
  expect(screen.getByLabelText(/Hypothèse à prévisualiser/)).toHaveValue("all");
  fireEvent.click(screen.getByText("Appliquer la correction fictive"));
  expect(screen.getByText(/^Aucune différence avec/)).toBeInTheDocument();
});

function openReading(id = "8") {
  openLotReview(id);
  fireEvent.click(screen.getByText("Suivre ma relecture"));
}
const markRead = () => fireEvent.click(screen.getByText("Marquer comme relu"));

it("281–282 distingue les numéros partagés sans valider le registre", () => {
  openReading("6");
  markRead();
  expect(screen.getByText(/^Avant le filtre/)).toHaveTextContent("1/51 lots relus, dont 1 en anomalie");
  chooseValue("Lot à examiner", "L1 (Delta)");
  expect(screen.getByText(/L1 \(Delta\) · Pas encore relu/)).toBeVisible();
  expect(screen.getByText(/^Contrôle global/)).toHaveTextContent("2 lots en anomalie");
  expect(screen.queryByText(/^Registre vérifié/)).toBeNull();
  expect(importEntities).not.toHaveBeenCalled();
});

it("283 retire un repère sans effet sur la sélection", () => {
  openReading();
  chooseValue("Lot à examiner", "L2 (Atlas)");
  markRead();
  fireEvent.click(screen.getByText("Retirer le repère"));
  expect(screen.getByLabelText("Lot à examiner")).toHaveValue("L2 (Atlas)");
  expect(screen.getByText(/^Avant le filtre/)).toHaveTextContent("0/32");
});

it("284–285 détecte un changement de lignes à montant inchangé et retrouve la version relue", () => {
  openReading("9");
  markRead();
  fireEvent.click(screen.getByRole("checkbox", { name: /Regrouper/ }));
  expect(screen.getByText(/Contenu modifié, à relire/)).toBeVisible();
  chooseValue("État de relecture", "changed");
  expect(screen.getByText("1 lot proposé")).toBeVisible();
  fireEvent.click(screen.getByText("Annuler la dernière correction"));
  expect(screen.getByText("Aucun lot dans cet état de relecture.")).toBeVisible();
  chooseValue("État de relecture", "read");
  expect(screen.getByText(/L1 \(Atlas\) · Relu à jour/)).toBeVisible();
});

it("286 garde le tri et le focus pour passer au prochain lot non lu", () => {
  openReading();
  fireEvent.click(screen.getByText("Lots en anomalie"));
  chooseValue("Ordre des lots", "gap");
  markRead();
  fireEvent.click(screen.getByText("Prochain lot à relire"));
  const lot = screen.getByLabelText("Lot à examiner");
  expect(lot).toHaveFocus();
  expect(lot).toHaveValue("L12 (Delta)");
  fireEvent.click(screen.getByText("Prochain lot à relire"));
  expect(lot).toHaveValue("L1 (Atlas)");
});

it("287 termine une sélection sans la présenter comme conforme", () => {
  openReading();
  chooseValue("Société à examiner", "Delta");
  fireEvent.click(screen.getByText("Lots en anomalie"));
  chooseValue("État de relecture", "pending");
  fireEvent.click(screen.getByText("Suivre ma relecture"));
  markRead();
  expect(screen.getByLabelText("État de relecture")).toHaveFocus();
  expect(screen.getByText(/Tous les lots de cette sélection/)).toBeVisible();
  expect(screen.getByText(/^Contrôle global/)).toHaveTextContent("3 lots en anomalie");
});

it("288–289 garde les repères après remise à zéro des filtres et annule leur effacement", () => {
  openReading();
  markRead();
  chooseValue("État de relecture", "read");
  fireEvent.click(screen.getByText("Réinitialiser la vue des lots"));
  expect(screen.getByText(/^Avant le filtre/)).toHaveTextContent("1/32");
  fireEvent.click(screen.getByText("Effacer les repères de l’exercice"));
  expect(screen.getByText(/^Avant le filtre/)).toHaveTextContent("0/32");
  fireEvent.click(screen.getByText("Annuler l’effacement des repères"));
  expect(screen.getByText(/^Avant le filtre/)).toHaveTextContent("1/32");
});

it("290 ne transfère ni repères ni sauvegarde à un autre exercice", () => {
  openReading();
  markRead();
  fireEvent.click(screen.getByText("Effacer les repères de l’exercice"));
  chooseValue("Exemple à vérifier", "6");
  expect(screen.queryByText("Annuler l’effacement des repères")).toBeNull();
  expect(screen.getByText(/^Avant le filtre/)).toHaveTextContent("0/51");
});

function openStorageCalendar() {
  openTarget();
  fireEvent.click(screen.getByText("Examiner le stockage mois par mois"));
}

it.each([1, 3, 6, 12, 18, 24])("311–312 rapproche l’échéancier à %i mois et le calcul de marge", months => {
  for (const reserve of [0, 10, 20, 30, 50]) {
    const scenario = { ...sample, files: 1, monthly: 5, size: 1, reserve };
    const target = { months, buffer: 50 };
    const rows = storageCalendar(scenario, target);
    const goal = storageTarget(scenario, target);
    expect(rows).toHaveLength(months + 1);
    expect(rows.at(-1)).toMatchObject({ versions: goal.versions, margin: goal.end });
    expect(rows.find(row => row.margin < 0)?.month ?? null).toBe(goal.firstBreach);
  }
});

it("313–314 sépare la marge atteinte du premier dépassement de capacité", () => {
  openStorageCalendar();
  chooseValue("Durée de stockage simulée", "24");
  expect(screen.getByText(/^Première perte/)).toHaveTextContent("Mois 18");
  expect(screen.getByText(/^Premier dépassement de capacité/)).toHaveTextContent("Mois 20");
  chooseValue("Point de contrôle", "17");
  expect(screen.getByText("Mois 17 · Marge atteinte exactement")).toBeVisible();
  fireEvent.click(screen.getByText("Voir le premier dépassement"));
  expect(screen.getByText(/^Au-delà de la capacité/)).toHaveTextContent("50 Mo");
  fireEvent.click(screen.getByText("Point précédent"));
  expect(screen.getByText("Mois 19 · Capacité atteinte")).toBeVisible();
  expect(screen.getByText(/^Pour retrouver la marge/)).toHaveTextContent("100 Mo");
});

it("315–316 calcule les ajouts cumulés et les fichiers entiers encore possibles", () => {
  openStorageCalendar();
  chooseValue("Réserve pour versions", "10");
  chooseValue("Point de contrôle", "1");
  expect(screen.getByText(/^Ajouts cumulés/)).toHaveTextContent("20 fichiers");
  expect(screen.getByText(/^Versions cumulées/)).toHaveTextContent("10 Mo");
  expect(screen.getByText(/^Volume total prévu/)).toHaveTextContent("1 110 Mo");
  expect(screen.getByText(/^Encore possibles/)).toHaveTextContent("143 fichiers");
});

it("317–318 isole les alertes, respecte les bornes et revient au début", () => {
  openStorageCalendar();
  fireEvent.click(screen.getByText("Limiter aux pertes de marge"));
  expect(screen.getByText(/^Aucune perte de marge/)).toBeVisible();
  chooseValue("Durée de stockage simulée", "24");
  expect(screen.getByLabelText("Point de contrôle")).toHaveValue("18");
  expect(screen.getByText("Point précédent")).toBeDisabled();
  chooseValue("Point de contrôle", "24");
  expect(screen.getByText("Point suivant")).toBeDisabled();
  fireEvent.click(screen.getByText("Voir toute la période"));
  expect(screen.getByLabelText("Point de contrôle")).toHaveValue("0");
});

it("319 affiche le déficit initial même sans ajout mensuel", () => {
  openStorageCalendar();
  chooseValue("Espace déjà utilisé", "2000");
  chooseValue("Nouveaux fichiers par mois", "0");
  expect(screen.getByText(/^Premier dépassement de capacité/)).toHaveTextContent("Ajout initial");
  chooseValue("Point de contrôle", "12");
  expect(screen.getByText(/^Au-delà de la capacité/)).toHaveTextContent("50 Mo");
});

it("320 borne le mois si l’horizon change et isole les sociétés", () => {
  openStorageCalendar();
  chooseValue("Point de contrôle", "12");
  chooseValue("Durée de stockage simulée", "3");
  expect(screen.getByLabelText("Point de contrôle")).toHaveValue("3");
  chooseValue("Société du scénario", "1");
  expect(screen.getByLabelText("Point de contrôle")).toHaveValue("0");
});
