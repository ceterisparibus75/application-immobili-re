import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { getOnboardingProgress } from "@/actions/onboarding";
import { OnboardingChecklist } from "./onboarding-checklist";

const db = vi.hoisted(() => ({
  society: { findUnique: vi.fn() }, lease: { count: vi.fn() },
  bankAccount: { count: vi.fn() }, invoice: { count: vi.fn() },
}));
const authorize = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/lib/permissions", () => ({ ForbiddenError: class extends Error {} }));
vi.mock("@/lib/action-society", () => ({
  requireSocietyActionContext: authorize, UnauthenticatedActionError: class extends Error {},
}));

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
});

async function progress(mask: number, company = "Atlas") {
  db.society.findUnique.mockResolvedValue({
    siret: mask & 1 ? "12345678901234" : " ", email: "demo@example.invalid",
    senderStatus: mask & 16 ? "verified" : "pending",
  });
  db.lease.count.mockResolvedValue(Number(Boolean(mask & 2)));
  db.bankAccount.count.mockResolvedValue(Number(Boolean(mask & 4)));
  db.invoice.count.mockResolvedValue(Number(Boolean(mask & 8)));
  const result = await getOnboardingProgress(company);
  expect(authorize).toHaveBeenCalledWith(company, { minRole: "LECTURE", module: "dashboard", permission: "read" });
  if (!result.data) throw new Error("Progression absente");
  return result.data;
}

it.each(Array.from({ length: 32 }, (_, i) => i))("101 ignore l’option pour la combinaison %i", async mask => {
  const data = await progress(mask);
  const completed = [1, 2, 4, 8].filter(bit => mask & bit).length;
  expect(data).toMatchObject({ total: 4, completed, percent: completed * 25, allRequiredDone: completed === 4 });
  expect(data.steps.filter(step => step.optional).map(step => step.done)).toEqual([Boolean(mask & 16)]);
});

it.each([15, 31])("102 retire la carte à 100 %% pour la combinaison %i", async mask => {
  const { container } = render(<OnboardingChecklist societyId="Atlas" progress={await progress(mask)} />);
  expect(container).toBeEmptyDOMElement();
});

it("103 indique le champ manquant sans exposer la valeur du profil", async () => {
  const data = await progress(0);
  expect(data.steps[0].description).toBe("Complétez le SIRET.");
  expect(JSON.stringify(data)).not.toContain("demo@example.invalid");
});

it("104 annonce les compteurs obligatoires et le pourcentage", async () => {
  render(<OnboardingChecklist societyId="Atlas" progress={await progress(19)} />);
  expect(screen.getByRole("status")).toHaveTextContent("2/4 · 50 %");
  expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "50");
  expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuetext", "2 sur 4");
});

it("105 dirige vers la dernière obligation même si l’option est en attente", async () => {
  render(<OnboardingChecklist societyId="Atlas" progress={await progress(7)} />);
  expect(screen.getByRole("link", { name: /Dernière étape/ })).toHaveAttribute("href", "/facturation");
});

it("106 distingue les réglages optionnels du parcours requis", async () => {
  render(<OnboardingChecklist societyId="Atlas" progress={await progress(1)} />);
  fireEvent.click(screen.getByText("Facultatif · 0/1"));
  expect(screen.getByText(/Ces réglages/)).toBeVisible();
  expect(screen.getByRole("link", { name: /Configurer/ })).toHaveAttribute("href", "/parametres/facturation");
});

it("107 filtre et rétablit les étapes sans modifier les compteurs", async () => {
  render(<OnboardingChecklist societyId="Atlas" progress={await progress(3)} />);
  const list = within(screen.getByRole("list", { name: "Étapes obligatoires" }));
  fireEvent.click(screen.getByText(/Voir seulement/));
  expect(list.getAllByRole("listitem")).toHaveLength(2);
  expect(screen.getByRole("status")).toHaveTextContent("2/4");
  fireEvent.click(screen.getByText(/Voir toutes/));
  expect(list.getAllByRole("listitem")).toHaveLength(4);
});

const reduceCard = () => fireEvent.click(screen.getByRole("button", { name: /Réduire/ }));

it("108 restaure une carte réduite même après remontage", async () => {
  const card = <OnboardingChecklist societyId="Atlas" progress={await progress(3)} />;
  const view = render(card);
  reduceCard();
  view.unmount();
  render(card);
  fireEvent.click(screen.getByText(/Revoir la prise/));
  expect(screen.getByRole("progressbar")).toBeVisible();
});

it("109 ne réouvre pas pour l’option mais réagit au changement des obligations à nombre égal", async () => {
  const view = render(<OnboardingChecklist societyId="Atlas" progress={await progress(1)} />);
  reduceCard();
  view.rerender(<OnboardingChecklist societyId="Atlas" progress={await progress(17)} />);
  expect(screen.getByText(/Revoir la prise/)).toBeVisible();
  view.rerender(<OnboardingChecklist societyId="Atlas" progress={await progress(18)} />);
  expect(screen.getByRole("link", { name: /Prochaine étape/ })).toHaveAttribute("href", "/societes/Atlas/modifier");
});

it("110 isole la réduction et les liens entre sociétés", async () => {
  const view = render(<OnboardingChecklist societyId="Atlas" progress={await progress(0)} />);
  reduceCard();
  view.rerender(<OnboardingChecklist societyId="Delta" progress={await progress(0, "Delta")} />);
  expect(screen.getByRole("link", { name: /Prochaine étape/ })).toHaveAttribute("href", "/societes/Delta/modifier");
});

const explainTitle = "Comprendre ma progression";
const toggleExplanation = () => fireEvent.click(screen.getByText(explainTitle));
const chooseCriterion = (value: string) => fireEvent.change(screen.getByLabelText("Étape à examiner"), { target: { value } });
const simulate = (name: string) => fireEvent.click(screen.getByRole("checkbox", { name }));
const projection = () => screen.getByText(/^Projection ·/);
async function explain(mask = 0) {
  const view = render(<OnboardingChecklist societyId="Atlas" progress={await progress(mask)} />);
  toggleExplanation();
  return view;
}

it("131 ouvre le premier critère manquant et laisse le compteur réel intact", async () => {
  await explain(3);
  expect(screen.getByLabelText("Étape à examiner")).toHaveValue("bank_account");
  expect(screen.getByText("Étape non validée · Obligatoire")).toBeVisible();
  expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "50");
});

it.each([
  ["society_profile", /Le SIRET et l’adresse de contact/],
  ["first_lease", /Un brouillon ou un bail terminé/],
  ["bank_account", /même saisi manuellement/],
  ["first_invoice_sent", /Les avoirs et les quittances/],
  ["sender_email", /distincte de l’adresse de contact/],
] as const)("132–136 explique le critère %s sans relire la base", async (key, text) => {
  await explain(0);
  chooseCriterion(key);
  expect(screen.getByText(text)).toBeVisible();
  expect(db.society.findUnique).toHaveBeenCalledTimes(1);
  expect(db.invoice.count).toHaveBeenCalledTimes(1);
  expect(authorize).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("combobox")).toHaveValue(key);
});

it.each([0, 1, 3, 7, 16, 23])("137 projette toutes les étapes sans modifier la progression %i", async mask => {
  await explain(mask);
  const original = screen.getByRole("progressbar").getAttribute("aria-valuenow");
  const boxes = screen.getAllByRole("checkbox");
  expect(boxes).toHaveLength(4 - Number(original) / 25);
  expect(screen.queryByRole("checkbox", { name: "Adresse expéditrice" })).toBeNull();
  boxes.forEach((box, index) => {
    fireEvent.click(box);
    expect(projection()).toHaveTextContent((Number(original) + (index + 1) * 25) + " %");
  });
  expect(screen.getByText(/Objectif atteint dans la simulation/)).toBeVisible();
  expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", original);
  expect(screen.queryByText("Examiner la suite")).toBeNull();
});

it("138 rejoint le prochain critère et permet de retirer une hypothèse", async () => {
  await explain();
  simulate("Compte actif");
  simulate("Profil société");
  fireEvent.click(screen.getByText("Examiner la suite"));
  expect(screen.getByRole("combobox")).toHaveValue("first_lease");
  fireEvent.click(screen.getByText("Annuler le dernier ajout"));
  expect(screen.getByRole("checkbox", { name: "Compte actif" })).toBeChecked();
  expect(screen.getByRole("checkbox", { name: "Profil société" })).not.toBeChecked();
  simulate("Compte actif");
  expect(projection()).toHaveTextContent("0/4 · 0 %");
  expect(screen.getByText("Annuler le dernier ajout")).toBeDisabled();
});

it("139 reprend après une pause et efface explicitement sans modifier les réglages", async () => {
  await explain(1);
  simulate("Compte actif");
  toggleExplanation(); toggleExplanation();
  expect(projection()).toHaveTextContent("2/4 · 50 %");
  fireEvent.click(screen.getByText("Fermer et effacer la simulation"));
  expect(screen.getByText(explainTitle)).toHaveFocus();
  toggleExplanation();
  expect(projection()).toHaveTextContent("1/4 · 25 %");
  expect(localStorage.length).toBe(0);
});

it("140 garde les hypothèses pour une option et les invalide si les obligations changent", async () => {
  const view = await explain(1);
  simulate("Compte actif");
  view.rerender(<OnboardingChecklist societyId="Atlas" progress={await progress(17)} />);
  chooseCriterion("sender_email");
  expect(screen.getByText("Étape validée · Hors calcul")).toBeVisible();
  expect(projection()).toHaveTextContent("2/4 · 50 %");
  view.rerender(<OnboardingChecklist societyId="Atlas" progress={await progress(18)} />);
  toggleExplanation();
  expect(projection()).toHaveTextContent("1/4 · 25 %");
});

it("140 ne transfère aucune hypothèse à une autre société", async () => {
  const view = await explain(1);
  simulate("Compte actif");
  view.rerender(<OnboardingChecklist societyId="Delta" progress={await progress(1, "Delta")} />);
  toggleExplanation();
  expect(screen.getByRole("checkbox", { name: "Compte actif" })).not.toBeChecked();
  expect(projection()).toHaveTextContent("1/4 · 25 %");
});

const compareSteps = () => fireEvent.click(screen.getByText("Comparer deux parcours"));
const press = (label: string) => fireEvent.click(screen.getByRole("button", { name: label }));

it.each([1, 17])("261–264 propose seulement les paliers encore accessibles, option comprise (%i)", async mask => {
  await explain(mask);
  compareSteps();
  const targets = within(screen.getByRole("group", { name: "Objectif de progression" }));
  expect(targets.getAllByRole("button").map(item => item.textContent)).toEqual(["50 %", "75 %", "100 %"]);
  press("75 %");
  expect(screen.getByText(/^Pour atteindre/)).toHaveTextContent("2 étapes");
  expect(screen.getByText(/^Suggestion/)).toHaveTextContent("Bail en cours, Compte actif");
  press("Compléter jusqu’à la cible");
  expect(projection()).toHaveTextContent("3/4 · 75 %");
  expect(screen.getByText(/^Gain simulé/)).toHaveTextContent("50 points");
  expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "25");
  expect(screen.getByText("Cible atteinte dans cet essai.")).toBeVisible();
  expect(screen.getByText("Compléter jusqu’à la cible")).toBeDisabled();
});

it("265 préserve le choix manuel au-delà de la cible", async () => {
  await explain();
  compareSteps();
  simulate("Facture envoyée");
  press("50 %");
  press("Compléter jusqu’à la cible");
  press("25 %");
  expect(screen.getByText(/Cible dépassée/)).toBeVisible();
  expect(screen.getByRole("checkbox", { name: "Facture envoyée" })).toBeChecked();
  expect(projection()).toHaveTextContent("2/4");
});

it("266 rétablit les hypothèses dans l’ordre et abandonne la pile après un autre choix", async () => {
  await explain();
  simulate("Compte actif");
  simulate("Bail en cours");
  press("Annuler le dernier ajout");
  press("Annuler le dernier ajout");
  press("Rétablir le dernier ajout");
  expect(screen.getByRole("checkbox", { name: "Compte actif" })).toBeChecked();
  simulate("Profil société");
  expect(screen.getByText("Rétablir le dernier ajout")).toBeDisabled();
});

it("267–269 distingue deux parcours de même progression, reprend et remplace le témoin", async () => {
  await explain(1);
  compareSteps();
  simulate("Compte actif");
  press("Garder ce parcours en mémoire");
  press("Décocher toutes les hypothèses");
  simulate("Bail en cours");
  expect(screen.getByText(/^Même progression/)).toBeVisible();
  expect(screen.getByText(/^En plus/)).toHaveTextContent("Bail en cours");
  expect(screen.getByText(/^En moins/)).toHaveTextContent("Compte actif");
  press("Reprendre le parcours témoin");
  expect(screen.getByRole("checkbox", { name: "Compte actif" })).toBeChecked();
  simulate("Bail en cours");
  press("Remplacer le parcours témoin");
  expect(screen.getByText(/^Parcours témoin/)).toHaveTextContent("3/4");
  press("Effacer le parcours témoin");
  expect(projection()).toHaveTextContent("3/4");
  expect(localStorage.length).toBe(0);
});

it.each(["close", "society", "pending"])("270 efface le témoin et la cible après %s", async reason => {
  const view = await explain();
  compareSteps();
  press("50 %");
  press("Compléter jusqu’à la cible");
  press("Garder ce parcours en mémoire");
  if (reason === "close") press("Fermer et effacer la simulation");
  else {
    const id = reason === "society" ? "Delta" : "Atlas";
    view.rerender(<OnboardingChecklist societyId={id} progress={await progress(reason === "pending" ? 1 : 0, id)} />);
  }
  toggleExplanation();
  compareSteps();
  expect(screen.queryByText(/^Parcours témoin/)).toBeNull();
  expect(screen.getByRole("button", { name: "100 %" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByText("Rétablir le dernier ajout")).toBeDisabled();
});
