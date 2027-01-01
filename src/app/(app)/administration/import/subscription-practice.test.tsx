import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { PortfolioPractice } from "./portfolio-practice";

const society = vi.hoisted(() => ({ id: "demo" }));
vi.mock("@/providers/society-provider", () => ({ useSociety: () => ({ activeSociety: society }) }));

function click(label: string) {
  fireEvent.click(screen.getByText(label));
}

function start() {
  const view = render(<PortfolioPractice />);
  click("Essayer une reprise fictive");
  click("Essayer un abonnement fictif");
  return view;
}

function choose(index: number) {
  fireEvent.change(screen.getByLabelText("Formule à essayer"), { target: { value: String(index) } });
}

function accept() {
  click("Examiner le choix");
  click("Simuler un accord");
}

function period(month: number) {
  expect(screen.getByText("Période fictive · mois " + month)).toBeVisible();
}

it.each([[1, 0], [2, 0], [3, 1], [5, 1], [6, 2]])("51 ne propose que les offres compatibles pour %i utilisateurs", (users, first) => {
  start();
  if (users !== 2) {
    fireEvent.change(screen.getByLabelText(/Utilisateurs fictifs/), { target: { value: String(users) } });
    click("Essayer un abonnement fictif");
  }
  const options = screen.getByLabelText("Formule à essayer") as HTMLSelectElement;
  expect(options).toHaveValue(String(first));
  expect(Array.from(options.options).map(option => option.disabled)).toEqual([first > 0, first > 1, false]);
  if (first > 0) {
    choose(0);
    expect(options).toHaveValue(String(first));
  }
});

it("52 permet de revoir ou abandonner le choix sans créer un historique", () => {
  start();
  choose(1);
  click("Examiner le choix");
  expect(screen.getByText(/Choix proposé/)).toHaveTextContent("Pro à 79 €");
  click("Abandonner ce choix");
  expect(screen.getByText("Aucune formule active")).toBeVisible();
  expect(screen.queryByText(/Historique fictif/)).toBeNull();
});

it("53 simule le refus puis une seule adhésion sur la même offre", () => {
  start();
  choose(1);
  click("Examiner le choix");
  click("Simuler un refus");
  expect(screen.queryByText(/Formule en cours/)).toBeNull();
  const retry = screen.getByText("Réessayer avec succès");
  fireEvent.click(retry);
  fireEvent.click(retry);
  expect(screen.getByText(/Formule en cours/)).toHaveTextContent("Pro à 79 €");
  expect(screen.getByText("Historique fictif (2)")).toBeVisible();
});

it("54 chiffre les variations dans les deux sens et conserve la période", () => {
  start();
  accept();
  choose(1);
  expect(screen.getByText(/Variation mensuelle/)).toHaveTextContent("+60 €");
  accept();
  choose(0);
  expect(screen.getByText(/Variation mensuelle/)).toHaveTextContent("-60 €");
  accept();
  period(1);
  expect(screen.getByText(/Formule en cours/)).toHaveTextContent("Starter");
});

it("55 conserve la formule initiale après un changement refusé", () => {
  start();
  accept();
  choose(2);
  click("Examiner le choix");
  click("Simuler un refus");
  expect(screen.getByText(/Formule en cours/)).toHaveTextContent("Starter");
  click("Abandonner ce choix");
  expect(screen.getByLabelText("Formule à essayer")).toHaveValue("0");
});

it("56 renouvelle à la période suivante avec la même offre", () => {
  start();
  accept();
  click("Simuler le mois suivant");
  period(2);
  expect(screen.getByText(/Formule en cours/)).toHaveTextContent("Starter");
});

it("57 régularise sans avancer de nouveau le mois", () => {
  start();
  accept();
  click("Simuler une échéance refusée");
  period(2);
  expect(screen.queryByText("Simuler le mois suivant")).toBeNull();
  expect(screen.queryByLabelText("Formule à essayer")).toBeNull();
  click("Simuler la régularisation");
  period(2);
  expect(screen.getByText("Abonnement fictif actif")).toBeVisible();
});

it("58 exige une confirmation avant de programmer la fin", () => {
  start();
  accept();
  click("Préparer la fin fictive");
  expect(screen.queryByText("Simuler la fin de période")).toBeNull();
  click("Conserver la formule");
  expect(screen.getByText("Historique fictif (1)")).toBeVisible();
  click("Préparer la fin fictive");
  click("Confirmer la fin fictive");
  expect(screen.getByText(/Formule en cours/)).toHaveTextContent("Starter");
  expect(screen.queryByText("Confirmer la fin fictive")).toBeNull();
});

it("59 distingue retrait et fin effective", () => {
  start();
  accept();
  click("Préparer la fin fictive");
  click("Confirmer la fin fictive");
  click("Retirer la fin programmée");
  click("Simuler le mois suivant");
  period(2);
  click("Préparer la fin fictive");
  click("Confirmer la fin fictive");
  click("Simuler la fin de période");
  expect(screen.getByText("Abonnement fictif terminé")).toBeVisible();
  expect(screen.queryByText(/Formule en cours/)).toBeNull();
  expect(screen.queryByText("Simuler le mois suivant")).toBeNull();
});

it("60 garde un journal ordonné en pause et repart à zéro sur demande", () => {
  start();
  accept();
  click("Simuler une échéance refusée");
  click("Simuler la régularisation");
  click("Essayer un abonnement fictif");
  click("Essayer un abonnement fictif");
  click("Historique fictif (3)");
  const list = screen.getByText("Historique fictif (3)").parentElement!;
  expect(within(list).getAllByRole("listitem").map(row => row.textContent)).toEqual([
    "Mois 1 · Début avec Starter", "Mois 2 · Échéance refusée", "Mois 2 · Échéance régularisée",
  ]);
  click("Recommencer le parcours");
  period(1);
  expect(screen.queryByText(/Historique fictif/)).toBeNull();
});

it("60 oublie le journal si le registre devient invalide ou la société change", () => {
  const { rerender } = start();
  accept();
  fireEvent.change(screen.getByLabelText(/Exemple à vérifier/), { target: { value: "1" } });
  expect(screen.queryByText("Essayer un abonnement fictif")).toBeNull();
  click("Appliquer la correction fictive");
  click("Essayer un abonnement fictif");
  expect(screen.queryByText(/Historique fictif/)).toBeNull();
  accept();
  try {
    society.id = "autre";
    rerender(<PortfolioPractice />);
    expect(screen.queryByText(/Historique fictif/)).toBeNull();
    expect(screen.queryByText(/Formule en cours/)).toBeNull();
  } finally { society.id = "demo"; }
});

function compare() {
  click("Comparer les formules compatibles");
  return within(screen.getByText("Comparer les formules compatibles").closest("details")!);
}
function ceiling(value: string) {
  fireEvent.change(screen.getByLabelText(/Plafond total HT/), { target: { value } });
}

it.each([[1, 19], [3, 57], [6, 114], [12, 228], [24, 456]])("compare à tarif constant sur %i mois", (months, total) => {
  start();
  const panel = compare();
  fireEvent.change(panel.getByLabelText("Durée de comparaison"), { target: { value: String(months) } });
  expect(panel.getByText(/^Starter ·/)).toHaveTextContent(`${total},00 € HT sur ${months} mois`);
  expect(panel.getByText(/^Pro ·/)).toHaveTextContent(`${months} mois`);
});

it("limite le comparatif aux offres possibles pour la société fictive", () => {
  start();
  fireEvent.change(screen.getByLabelText(/Utilisateurs fictifs/), { target: { value: "6" } });
  click("Essayer un abonnement fictif");
  const panel = compare();
  expect(panel.queryByText(/^Starter|^Pro ·/)).toBeNull();
  expect(panel.getByText(/^Enterprise ·/)).toBeVisible();
  expect(panel.getByText(/1 sur 1/)).toBeVisible();
});

it("distingue un centime au-dessus ou au-dessous du seuil et l’égalité", () => {
  start();
  const panel = compare();
  ceiling("228,01");
  expect(panel.getByText(/Marge · 0,01/)).toBeVisible();
  ceiling("227.99");
  expect(panel.getByText(/Dépassement · 0,01/)).toBeVisible();
  ceiling("228");
  expect(panel.getByText("Plafond atteint")).toBeVisible();
  click("Masquer les dépassements");
  expect(panel.queryByText(/^Pro ·/)).toBeNull();
});

it.each(["-1", "1e2", "1,111", "12345678", "1,"])("signale un plafond incorrect %s sans cacher les offres", value => {
  start();
  const panel = compare();
  ceiling(value);
  expect(panel.getByRole("alert")).toBeVisible();
  expect(panel.queryByRole("checkbox")).toBeNull();
  expect(panel.getByText(/3 sur 3/)).toBeVisible();
});

it("explique un plafond nul et retire les filtres sans changer le choix", () => {
  start();
  choose(1);
  const panel = compare();
  ceiling("0");
  click("Masquer les dépassements");
  expect(panel.getByText(/Aucune formule dans ce budget/)).toHaveTextContent(/228,00 € HT.*masque le choix/);
  click("Réinitialiser la comparaison");
  expect(panel.getByText(/3 sur 3/)).toBeVisible();
  expect(screen.getByLabelText("Formule à essayer")).toHaveValue("1");
});

it("chiffre hausse et baisse sans accord ni changement de période", () => {
  start();
  choose(1);
  accept();
  const panel = compare();
  expect(panel.getByText(/Économie face/)).toHaveTextContent("720,00 €");
  expect(panel.getByText(/Surcoût face/)).toHaveTextContent("1 440,00 €");
  click("Sélectionner Starter");
  expect(screen.getByText("Comparer les formules compatibles")).toHaveFocus();
  expect(screen.getByLabelText("Formule à essayer")).toHaveValue("0");
  expect(screen.getByText(/Formule en cours/)).toHaveTextContent("Pro");
  expect(screen.getByText("Historique fictif (1)")).toBeVisible();
  period(1);
});

it("efface aussi le plafond quand on recommence avant tout accord", () => {
  start();
  compare();
  ceiling("17");
  click("Recommencer le parcours");
  expect(compare().getByLabelText(/Plafond total HT/)).toHaveValue("");
});

function historySelect(name: string, value: string) {
  fireEvent.change(screen.getByLabelText(name), { target: { value } });
}
function journal() {
  start();
  accept();
  choose(1);
  click("Examiner le choix");
  click("Simuler un refus");
  click("Abandonner ce choix");
  click("Simuler une échéance refusée");
  click("Simuler un nouvel échec");
  click("Simuler la régularisation");
  click("Historique fictif (5)");
  return within(screen.getByText("Historique fictif (5)").parentElement!);
}
it.each([[0, "19,00"], [1, "79,00"], [2, "199,00"]] as const)("231–233 garde une échéance unique sur la formule %i", (index, price) => {
  start();
  choose(index);
  accept();
  click("Simuler une échéance refusée");
  click("Simuler un nouvel échec");
  click("Simuler un nouvel échec");
  period(2);
  expect(screen.getByText(/^Une seule échéance/)).toHaveTextContent(price + " € HT. Tentatives refusées sur cette échéance · 3");
  click("Simuler la régularisation");
  expect(screen.queryByText(/^Une seule échéance/)).toBeNull();
  click("Simuler une échéance refusée");
  period(3);
  expect(screen.getByText(/^Une seule échéance/)).toHaveTextContent("échéance · 1");
});
it("234–236 croise mois, refus et offre visée même si elle est abandonnée", () => {
  const panel = journal();
  historySelect("Événements à afficher", "incident");
  expect(panel.getAllByRole("listitem")).toHaveLength(3);
  historySelect("Formule concernée", "Pro");
  expect(panel.getByRole("listitem")).toHaveTextContent("Refus simulé pour Pro");
  historySelect("Mois de l’historique", "2");
  expect(panel.getByText(/Aucun événement pour ces filtres/)).toBeVisible();
  expect(screen.getByText(/Formule en cours/)).toHaveTextContent("Starter");
});
it("237 trie en ordre inverse même le même mois et retrouve la chronologie", () => {
  const panel = journal();
  click("Plus récents en premier");
  expect(panel.getAllByRole("listitem")[0]).toHaveTextContent("Échéance régularisée");
  click("Plus récents en premier");
  expect(panel.getAllByRole("listitem")[0]).toHaveTextContent("Début avec Starter");
});
it("238–240 actualise le bilan filtré et restaure le journal complet sans modifier la fin", () => {
  const panel = journal();
  historySelect("Mois de l’historique", "2");
  expect(panel.getByText(/^Événements affichés/)).toHaveTextContent("3 sur 5. Refus dans la sélection · 2");
  historySelect("Événements à afficher", "end");
  expect(panel.getByText(/Aucun événement/)).toBeVisible();
  click("Préparer la fin fictive");
  click("Confirmer la fin fictive");
  expect(panel.getByRole("listitem")).toHaveTextContent("Fin programmée");
  click("Réinitialiser la vue de l’historique");
  expect(panel.getAllByRole("listitem")).toHaveLength(6);
  expect(screen.getByText("Retirer la fin programmée")).toBeVisible();
});

const renewTitle = "Vérifier les renouvellements fictifs";
function openRenewals() {
  click(renewTitle);
  return within(screen.getByText(renewTitle).parentElement!);
}

it("291 exclut adhésion, changement et refus de changement", () => {
  start();
  accept();
  choose(1);
  click("Examiner le choix");
  click("Simuler un refus");
  click("Réessayer avec succès");
  expect(screen.queryByText(renewTitle)).toBeNull();
  click("Simuler le mois suivant");
  const panel = openRenewals();
  expect(panel.getByText(/^Sur tout/)).toHaveTextContent("1 renouvellement pour 79,00 €");
  expect(panel.getByText(/^Essais refusés/)).toHaveTextContent("· 0");
});

it.each([[0, "19"], [1, "79"], [2, "199"]] as const)("292–295 conserve une échéance unique après trois refus pour %s", (index, price) => {
  start();
  choose(index);
  accept();
  click("Simuler une échéance refusée");
  click("Simuler un nouvel échec");
  click("Simuler un nouvel échec");
  const panel = openRenewals();
  expect(panel.getByText(/^Reste à/)).toHaveTextContent(price + ",00 €");
  expect(panel.getByText(/^Réglé dans/)).toHaveTextContent("0,00 €");
  expect(panel.getByText(/^Essais refusés/)).toHaveTextContent("· 3");
  click("Simuler la régularisation");
  expect(panel.getByText(/^Dont régularisé/)).toHaveTextContent(price + ",00 €");
  expect(panel.getByText(/^Réglé dans/)).toHaveTextContent(price + ",00 €");
  expect(panel.getByText(/^Reste à/)).toHaveTextContent("· 0,00 €");
  expect(panel.getAllByText(/^Échéance du mois/)).toHaveLength(1);
});

it("296–299 conserve les tarifs historiques et croise les filtres sans changer le total", () => {
  start();
  accept();
  click("Simuler le mois suivant");
  choose(1);
  accept();
  click("Simuler une échéance refusée");
  click("Simuler la régularisation");
  const panel = openRenewals();
  expect(panel.getByText(/^Sur tout/)).toHaveTextContent("2 renouvellements pour 98,00 €");
  expect(panel.getByText(/^Réglé dans/)).toHaveTextContent("98,00 €");
  expect(panel.getAllByText(/^Échéance du mois/)[0]).toHaveTextContent("mois 3 · Pro");
  historySelect("État du renouvellement", "incident");
  expect(panel.getByText(/^Réglé dans/)).toHaveTextContent("79,00 €");
  historySelect("Tarif à l’échéance", "Starter");
  expect(panel.getByText(/Aucun renouvellement/)).toBeVisible();
  historySelect("État du renouvellement", "paid");
  expect(panel.getByText(/^Réglé dans/)).toHaveTextContent("19,00 €");
  click("Afficher tous les renouvellements");
  expect(panel.getByText(/^Échéances sélectionnées/)).toHaveTextContent("2 sur 2");
  period(3);
});

it("300 conserve le bilan à la fin et le retire au redémarrage du parcours", () => {
  start();
  accept();
  click("Simuler le mois suivant");
  click("Préparer la fin fictive");
  click("Confirmer la fin fictive");
  click("Simuler la fin de période");
  expect(openRenewals().getByText(/^Sur tout/)).toHaveTextContent("1 renouvellement pour 19,00 €");
  click("Recommencer le parcours");
  expect(screen.queryByText(renewTitle)).toBeNull();
});
