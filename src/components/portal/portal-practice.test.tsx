import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { PortalPractice } from "./portal-practice";

it.each(["Atlas", "Delta"].flatMap(company => ["Camille", "Sacha"].map(profile => ({ company, profile }))))(
  "isole les trois exercices pour $company et $profile", ({ company, profile }) => {
    const { container } = render(<PortalPractice />);
    const choose = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
    const click = (text: string) => fireEvent.click(screen.getByText(text));
    click("Essayer le portail locataire fictif");
    choose("Société fictive", company);
    choose("Profil fictif", profile);
    const ref = company + (profile === "Camille" ? "-L1" : "-L2");
    click("Consulter un justificatif");
    expect(screen.getByText("Quittance fictive Q-" + ref)).toBeVisible();
    const insurance = "Préparer une attestation d’assurance";
    click(insurance);
    expect(screen.getByText("Vérifier la pièce")).toBeDisabled();
    choose("Attestation fictive", "2027");
    click(insurance);
    click("Suivre un ticket");
    expect(screen.getByText(/Ticket fictif/)).toHaveTextContent("T-" + ref);
    expect(screen.getByText(/En cours/)).toBeVisible();
    click(insurance);
    click("Vérifier la pièce");
    click("Retour à la saisie");
    expect(screen.getByLabelText("Attestation fictive")).toHaveValue("2027");
    click("Vérifier la pièce");
    expect(screen.getAllByText(/Brouillon/)).toHaveLength(1);
    choose("Profil fictif", profile === "Camille" ? "Sacha" : "Camille");
    expect(container).not.toHaveTextContent(ref);
    expect(screen.getByLabelText("Attestation fictive")).toHaveValue("");
    choose("Profil fictif", profile);
    click(insurance);
    choose("Attestation fictive", "2026");
    click("Vérifier la pièce");
    choose("Société fictive", company === "Atlas" ? "Delta" : "Atlas");
    expect(container).not.toHaveTextContent(ref);
    choose("Société fictive", company);
    expect(screen.queryByText(/Brouillon/)).toBeNull();
    expect(screen.getByLabelText("Attestation fictive")).toHaveValue("");
    expect(container.querySelector("input,form,a")).toBeNull();
  }
);

it("garde un seul brouillon après un double clic et attend un retour explicite", () => {
  render(<PortalPractice />);
  fireEvent.click(screen.getByText("Essayer le portail locataire fictif"));
  fireEvent.click(screen.getByText("Préparer une attestation d’assurance"));
  const piece = screen.getByLabelText("Attestation fictive");
  fireEvent.change(piece, { target: { value: "2027" } });
  const verify = screen.getByRole("button", { name: "Vérifier la pièce" });
  fireEvent.click(verify, { detail: 1 });
  fireEvent.click(verify, { detail: 2 });
  expect(screen.getAllByText(/Brouillon A-Atlas-L1/)).toHaveLength(1);
  expect(piece).toBeDisabled();
  expect(verify).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Retour à la saisie" }));
  expect(screen.queryByText(/Brouillon/)).toBeNull();
  expect(piece).toBeEnabled();
  expect(piece).toHaveValue("2027");
  expect(verify).toBeEnabled();
});

it("permet de choisir et effacer une année au clavier sans modifier un aperçu", () => {
  render(<PortalPractice />);
  fireEvent.click(screen.getByText("Essayer le portail locataire fictif"));
  fireEvent.click(screen.getByText("Préparer une attestation d’assurance"));
  const field = screen.getByLabelText("Attestation fictive");
  const clear = screen.getByText("Effacer le choix");
  expect(clear).toBeDisabled();
  fireEvent.keyDown(field, { key: "End", ctrlKey: true });
  expect(field).toHaveValue("");
  fireEvent.keyDown(field, { key: "End" });
  expect(field).toHaveValue("2027");
  fireEvent.keyDown(field, { key: "Home" });
  expect(field).toHaveValue("2026");
  fireEvent.click(screen.getByText("Vérifier la pièce"));
  expect(clear).toBeDisabled();
  fireEvent.click(screen.getByText("Retour à la saisie"));
  fireEvent.click(clear);
  expect(field).toHaveFocus();
  expect(field).toHaveValue("");
  expect(screen.getByText("Vérifier la pièce")).toBeDisabled();
});

it.each([["Profil fictif", "Sacha"], ["Société fictive", "Delta"]])(
  "conserve la réponse à la fermeture puis la vide au changement de %s", (label, value) => {
    render(<PortalPractice />);
    fireEvent.click(screen.getByText("Essayer le portail locataire fictif"));
    const toggle = () => fireEvent.click(screen.getByText("Suivre un ticket"));
    toggle();
    const reply = screen.getByLabelText(/Réponse fictive/);
    fireEvent.change(reply, { target: { value: "available" } });
    expect(screen.getByText(/Réponse préparée · Je suis disponible/)).toBeVisible();
    toggle();
    toggle();
    expect(reply).toHaveValue("available");
    fireEvent.change(reply, { target: { value: "other" } });
    expect(screen.getByText(/Pourriez-vous/)).toBeVisible();
    expect(screen.getByText(/Aucun envoi ni rendez-vous réservé/)).toBeVisible();
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
    expect(screen.getByLabelText(/Réponse fictive/)).toHaveValue("");
    expect(screen.queryByText(/Réponse préparée ·/)).toBeNull();
  },
);

it("rouvre chaque saisie au clavier et retire les raccourcis devenus inutiles", () => {
  render(<PortalPractice />);
  const click = (name: string) => fireEvent.click(screen.getByText(name));
  click("Essayer le portail locataire fictif");
  const insurance = "Préparer une attestation d’assurance";
  const ticket = "Suivre un ticket";
  const change = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  click(insurance);
  change(/Attestation fictive/, "2027");
  click(insurance);
  click(ticket);
  change(/Réponse fictive/, "other");
  click(ticket);
  click("Reprendre l’attestation 2027");
  expect(screen.getByText(insurance)).toHaveFocus();
  expect(screen.getByLabelText("Attestation fictive")).toBeVisible();
  click("Vérifier la pièce");
  click(insurance);
  click("Revoir l’aperçu 2027");
  expect(screen.getByText(/Brouillon A-/)).toBeVisible();
  click("Reprendre la réponse");
  expect(screen.getByText(ticket)).toHaveFocus();
  expect(screen.getByText(/Pourriez-vous/)).toBeVisible();
  change(/Réponse fictive/, "");
  expect(screen.queryByText("Reprendre la réponse")).toBeNull();
  click("Retour à la saisie");
  click("Effacer le choix");
  expect(screen.queryByRole("group", { name: "Saisies en cours" })).toBeNull();
});

it.each([
  ["Novembre 2026", "Quittance fictive Q-", "850,25", "0,00", ["4 novembre 850,25"]],
  ["Octobre 2026", "Quittance fictive Q-", "850,25", "0,00", ["5 octobre 500,00", "12 octobre 350,25"]],
  ["Décembre 2026", "Reçu partiel fictif R-", "600,00", "250,25", ["2 décembre 600,00"]],
] as const)("affiche les versements et le solde de %s", (month, title, paid, due, lines) => {
  render(<PortalPractice />);
  fireEvent.click(screen.getByText("Essayer le portail locataire fictif"));
  fireEvent.click(screen.getByText("Consulter un justificatif"));
  fireEvent.change(screen.getByLabelText("Mois du justificatif"), { target: { value: month } });
  expect(screen.getByText(title + "Atlas-L1")).toBeVisible();
  expect(screen.getByText(month + " · Camille")).toBeVisible();
  expect(screen.getByText("Total versé").nextElementSibling).toHaveTextContent(paid + " €");
  expect(screen.getByText("Reste à payer").nextElementSibling).toHaveTextContent(due + " €");
  const items = within(screen.getByRole("list", { name: "Versements de " + month })).getAllByRole("listitem");
  expect(items).toHaveLength(lines.length);
  lines.forEach((line, i) => expect(items[i].textContent?.replace(/\s/g, "")).toBe(line.replace(/\s/g, "") + "€"));
  if (due !== "0,00") expect(screen.queryByText(/Quittance fictive/)).toBeNull();
});

it.each([["Société fictive", "Delta"], ["Profil fictif", "Sacha"]])(
  "conserve le mois en pause et le réinitialise au changement de %s", (label, value) => {
    render(<PortalPractice />);
    fireEvent.click(screen.getByText("Essayer le portail locataire fictif"));
    const toggle = () => fireEvent.click(screen.getByText("Consulter un justificatif"));
    const period = () => screen.getByLabelText("Mois du justificatif");
    toggle();
    fireEvent.change(period(), { target: { value: "Décembre 2026" } });
    toggle();
    toggle();
    expect(period()).toHaveValue("Décembre 2026");
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
    expect(period()).toHaveValue("Novembre 2026");
    expect(screen.queryByText(/Reçu partiel/)).toBeNull();
    expect(screen.queryByText(/Atlas-L1/)).toBeNull();
  },
);

it("borne la navigation au premier et au dernier mois disponibles", () => {
  render(<PortalPractice />);
  fireEvent.click(screen.getByText("Essayer le portail locataire fictif"));
  fireEvent.click(screen.getByText("Consulter un justificatif"));
  const previous = screen.getByRole("button", { name: "Mois précédent" });
  const next = screen.getByRole("button", { name: "Mois suivant" });
  fireEvent.click(previous);
  expect(previous).toBeDisabled();
  expect(screen.getByLabelText("Mois du justificatif")).toHaveValue("Octobre 2026");
  fireEvent.click(next);
  fireEvent.click(next);
  expect(next).toBeDisabled();
  expect(screen.getByText(/Reçu partiel fictif/)).toBeVisible();
  fireEvent.click(previous);
  expect(screen.getByText(/Quittance fictive/)).toBeVisible();
  expect(screen.queryByText(/Reçu partiel fictif/)).toBeNull();
});

function openTenantSection(name: string) {
  render(<PortalPractice />);
  fireEvent.click(screen.getByText("Essayer le portail locataire fictif"));
  fireEvent.click(screen.getByText(name));
}

it("06 calcule le trimestre sans compter deux fois les versements fractionnés", () => {
  openTenantSection("Consulter un justificatif");
  fireEvent.click(screen.getByText("Bilan du trimestre"));
  expect(screen.getByText(/^Loyers prévus/)).toHaveTextContent("2 550,75 €");
  expect(screen.getByText(/^Versements cumulés/)).toHaveTextContent("2 300,50 €");
  expect(screen.getByText(/^Solde à régler/)).toHaveTextContent("250,25 €");
});

it("07 rejoint le mois non soldé et place le focus sur le mois", () => {
  openTenantSection("Consulter un justificatif");
  fireEvent.click(screen.getByText("Bilan du trimestre"));
  fireEvent.click(screen.getByText("Voir le mois à solder"));
  expect(screen.getByLabelText("Mois du justificatif")).toHaveFocus();
  expect(screen.getByLabelText("Mois du justificatif")).toHaveValue("Décembre 2026");
  expect(screen.queryByText(/Quittance fictive/)).toBeNull();
});

it("08 respecte les bornes du trimestre et les raccourcis avec modificateur", () => {
  openTenantSection("Consulter un justificatif");
  const month = screen.getByLabelText("Mois du justificatif");
  fireEvent.keyDown(month, { key: "ArrowUp", altKey: true });
  expect(month).toHaveValue("Novembre 2026");
  for (let n = 0; n < 2; n++) fireEvent.keyDown(month, { key: "ArrowUp" });
  expect(month).toHaveValue("Octobre 2026");
  for (let n = 0; n < 3; n++) fireEvent.keyDown(month, { key: "ArrowDown" });
  expect(month).toHaveValue("Décembre 2026");
});

it("09 conserve le créneau pendant une pause et le retire au changement de réponse", () => {
  openTenantSection("Suivre un ticket");
  const reply = screen.getByLabelText(/Réponse fictive/);
  fireEvent.change(reply, { target: { value: "other" } });
  fireEvent.change(screen.getByLabelText(/Créneau souhaité/), { target: { value: "L’après-midi" } });
  fireEvent.click(screen.getByText("Suivre un ticket"));
  fireEvent.click(screen.getByText("Reprendre la réponse"));
  expect(screen.getByText(/Pourriez-vous/)).toHaveTextContent("L’après-midi");
  fireEvent.change(reply, { target: { value: "available" } });
  expect(screen.queryByLabelText(/Créneau souhaité/)).toBeNull();
  fireEvent.change(reply, { target: { value: "other" } });
  expect(screen.getByLabelText(/Créneau souhaité/)).toHaveValue("");
});

it("10 compare la période au jour de visite sans conserver un avertissement périmé", () => {
  openTenantSection("Préparer une attestation d’assurance");
  const field = screen.getByLabelText("Attestation fictive");
  fireEvent.change(field, { target: { value: "2027" } });
  expect(screen.getByText(/La période débute après/)).toBeVisible();
  fireEvent.change(field, { target: { value: "2026" } });
  expect(screen.getByText(/La période indiquée inclut/)).toBeVisible();
  expect(screen.queryByText(/La période débute après/)).toBeNull();
  fireEvent.click(screen.getByText("Effacer le choix"));
  expect(screen.queryByText(/La période indiquée/)).toBeNull();
});

it("18 distingue les références des deux quittances d’un même lot", () => {
  openTenantSection("Consulter un justificatif");
  expect(screen.getByText(/Référence du mois/)).toHaveTextContent("Atlas-L1-2026-11");
  fireEvent.click(screen.getByText("Mois précédent"));
  expect(screen.getByText(/Référence du mois/)).toHaveTextContent("Atlas-L1-2026-10");
});

it("19 isole le motif par mois sans modifier le solde", () => {
  openTenantSection("Consulter un justificatif");
  fireEvent.click(screen.getByText("Préparer un signalement fictif"));
  fireEvent.change(screen.getByLabelText(/Motif pour/), { target: { value: "Versement absent" } });
  expect(screen.getByText(/Demande fictive/)).toHaveTextContent("Atlas-L1-2026-11 · Versement absent");
  fireEvent.click(screen.getByText("Mois suivant"));
  expect(screen.getByLabelText(/Motif pour/)).toHaveValue("");
  fireEvent.change(screen.getByLabelText(/Motif pour/), { target: { value: "Montant incorrect" } });
  expect(screen.getByText("Reste à payer").nextElementSibling).toHaveTextContent("250,25 €");
  expect(screen.getByText(/Signalements en attente · 2/)).toBeVisible();
});

it.each(["Société fictive", "Profil fictif"])("20 rouvre, efface et isole les signalements par %s", label => {
  openTenantSection("Consulter un justificatif");
  fireEvent.click(screen.getByText("Préparer un signalement fictif"));
  const reason = () => screen.getByLabelText(/Motif pour/);
  fireEvent.change(reason(), { target: { value: "Date à vérifier" } });
  fireEvent.click(screen.getByText("Préparer un signalement fictif"));
  fireEvent.click(screen.getByText("Mois précédent"));
  fireEvent.click(screen.getByText("Novembre 2026 · Date à vérifier"));
  expect(reason()).toHaveFocus();
  expect(reason()).toHaveValue("Date à vérifier");
  fireEvent.change(reason(), { target: { value: "" } });
  expect(screen.queryByText(/Signalements en attente/)).toBeNull();
  fireEvent.change(reason(), { target: { value: "Versement absent" } });
  fireEvent.change(screen.getByLabelText(label), { target: { value: label === "Société fictive" ? "Delta" : "Sacha" } });
  expect(screen.queryByText(/Signalements en attente/)).toBeNull();
  expect(reason()).toHaveValue("");
});

function openQuestions() {
  openTenantSection("Consulter un justificatif");
  fireEvent.click(screen.getByText("Préparer un signalement fictif"));
  const change = (value: string) => fireEvent.change(screen.getByLabelText(/Motif pour/), { target: { value } });
  change("Versement absent");
  fireEvent.click(screen.getByText("Mois suivant"));
  change("Date à vérifier");
  return change;
}

it("28 rejoint les demandes du profil depuis un volet fermé", () => {
  openQuestions();
  fireEvent.click(screen.getByText("Consulter un justificatif"));
  fireEvent.click(screen.getByText("Reprendre les signalements (2)"));
  const group = screen.getByRole("group", { name: "Signalements en attente" });
  expect(group).toBeVisible();
  expect(group).toHaveFocus();
});

it("29 rétablit le dernier motif effacé au bon mois et oublie le motif au changement de profil", () => {
  const change = openQuestions();
  change("");
  fireEvent.click(screen.getByText("Mois précédent"));
  fireEvent.click(screen.getByText("Rétablir le signalement de Décembre 2026"));
  expect(screen.getByLabelText("Mois du justificatif")).toHaveValue("Décembre 2026");
  expect(screen.getByLabelText(/Motif pour/)).toHaveValue("Date à vérifier");
  expect(screen.getByLabelText(/Motif pour/)).toHaveFocus();
  change("");
  fireEvent.change(screen.getByLabelText("Profil fictif"), { target: { value: "Sacha" } });
  expect(screen.queryByText(/Rétablir le signalement/)).toBeNull();
});

it("30 permet de renoncer puis d’effacer seulement les signalements du profil", () => {
  openQuestions();
  fireEvent.click(screen.getByText("Préparer une attestation d’assurance"));
  fireEvent.change(screen.getByLabelText("Attestation fictive"), { target: { value: "2027" } });
  fireEvent.click(screen.getByText("Suivre un ticket"));
  fireEvent.change(screen.getByLabelText(/Réponse fictive/), { target: { value: "available" } });
  fireEvent.click(screen.getByText("Effacer les signalements"));
  fireEvent.click(screen.getByText("Conserver"));
  expect(screen.getByText("Reprendre les signalements (2)")).toBeVisible();
  fireEvent.click(screen.getByText("Effacer les signalements"));
  fireEvent.click(screen.getByText("Tout effacer"));
  expect(screen.queryByText(/Reprendre les signalements/)).toBeNull();
  expect(screen.getByLabelText(/Motif pour/)).toHaveValue("");
  expect(screen.getByLabelText("Attestation fictive")).toHaveValue("2027");
  expect(screen.getByLabelText(/Réponse fictive/)).toHaveValue("available");
});

function visitSimulation(reply: string) {
  openTenantSection("Suivre un ticket");
  fireEvent.change(screen.getByLabelText(/Réponse fictive/), { target: { value: reply } });
  fireEvent.click(screen.getByText("Simuler la suite du ticket"));
}

it("38 garde le jour proposé pendant une pause et le retire au changement de réponse", () => {
  visitSimulation("other");
  fireEvent.change(screen.getByLabelText(/Jour souhaité/), { target: { value: "9 décembre" } });
  fireEvent.click(screen.getByText("Suivre un ticket"));
  fireEvent.click(screen.getByText("Reprendre la réponse"));
  expect(screen.getByText(/Jour proposé/)).toHaveTextContent("9 décembre");
  fireEvent.change(screen.getByLabelText(/Réponse fictive/), { target: { value: "available" } });
  expect(screen.queryByText(/Jour proposé/)).toBeNull();
});

it("39 refuse le créneau incomplet et invalide la confirmation après modification", () => {
  visitSimulation("other");
  const confirm = screen.getByText("Simuler la confirmation");
  expect(confirm).toBeDisabled();
  fireEvent.change(screen.getByLabelText(/Jour souhaité/), { target: { value: "10 décembre" } });
  expect(confirm).toBeDisabled();
  fireEvent.change(screen.getByLabelText(/Créneau souhaité/), { target: { value: "Le matin" } });
  fireEvent.click(confirm);
  expect(screen.getByText(/Créneau fictif/)).toHaveTextContent("10 décembre · Le matin");
  fireEvent.change(screen.getByLabelText(/Résultat fictif/), { target: { value: "fixed" } });
  fireEvent.change(screen.getByLabelText(/Jour souhaité/), { target: { value: "11 décembre" } });
  expect(screen.queryByText(/Ticket fictif résolu/)).toBeNull();
  expect(screen.queryByLabelText(/Résultat fictif/)).toBeNull();
});

it.each([["fixed", "Ticket fictif résolu"], ["again", "nouvelle intervention"], ["missed", "nouvelle date"]])(
  "40 explique le résultat %s et permet le retour à la proposition", (value, message) => {
    visitSimulation("available");
    fireEvent.click(screen.getByText("Simuler la confirmation"));
    fireEvent.change(screen.getByLabelText(/Résultat fictif/), { target: { value } });
    expect(screen.getByText(/Créneau fictif/)).toHaveTextContent(message);
    fireEvent.click(screen.getByText("Revenir à la proposition"));
    expect(screen.queryByText(/Créneau fictif/)).toBeNull();
    expect(screen.getByLabelText(/Réponse fictive/)).toHaveValue("available");
  },
);

function schedule() {
  render(<PortalPractice />);
  const click = (name: string) => fireEvent.click(screen.getByText(name));
  const choose = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
  click("Essayer le portail locataire fictif");
  click("Consulter un justificatif");
  click("Bilan du trimestre");
  click("Répartir le solde fictif");
  const lines = () => within(screen.getByRole("list", { name: "Calendrier fictif" })).getAllByRole("listitem");
  const step = "Simuler la prochaine mensualité";
  return { choose, click, lines, step };
}

it.each([2, 3, 4, 5, 6])("conserve chaque centime avec %i mensualités et les quatre avances", n => {
  const { choose, lines } = schedule();
  choose("Nombre de mensualités", String(n));
  for (const advance of [0, 2500, 5000, 10000]) {
    choose("Avance fictive", String(advance));
    const cents = lines().map(line => Number(line.textContent?.split("·")[1].replace(/\D/g, "")));
    expect(cents).toHaveLength(n);
    expect(Math.max(...cents) - Math.min(...cents)).toBeLessThanOrEqual(1);
    expect(cents.reduce((a, b) => a + b, advance)).toBe(25025);
    expect(cents).toEqual([...cents].sort((a, b) => b - a));
  }
});

it.each([29, 30, 31])("retrouve le jour %i après février", day => {
  const { choose, lines } = schedule();
  choose("Premier mois fictif", "1");
  choose("Jour de mensualité", String(day));
  expect(lines()[0]).toHaveTextContent("28 février 2027");
  expect(lines()[1]).toHaveTextContent(day + " mars 2027");
  expect(lines()[2]).toHaveTextContent(Math.min(day, 30) + " avril 2027");
});

it("refuse le dépassement même de quelques centimes et propose le minimum", () => {
  const { choose, click, step } = schedule();
  choose("Nombre de mensualités", "2");
  choose("Plafond mensuel fictif", "12500");
  expect(screen.getByText(/^Dépassement maximal/)).toHaveTextContent("0,13 €");
  expect(screen.getByText(step)).toBeDisabled();
  click("Choisir la durée minimale (3 mois)");
  expect(screen.getByText(step)).toBeEnabled();
});

it("recalcule les durées possibles après une avance", () => {
  const { choose, click, step } = schedule();
  choose("Plafond mensuel fictif", "2500");
  expect(screen.getByText(/^Aucune durée/)).toBeVisible();
  expect(screen.getByText(step)).toBeDisabled();
  choose("Avance fictive", "10000");
  expect(screen.getByText(step)).toBeDisabled();
  choose("Plafond mensuel fictif", "5000");
  click("Choisir la durée minimale (4 mois)");
  expect(screen.getByText(step)).toBeEnabled();
});

it("va au solde nul, revient en arrière et préserve le reçu", () => {
  const { choose, click, lines, step } = schedule();
  choose("Mois du justificatif", "Décembre 2026");
  choose("Avance fictive", "5000");
  click(step);
  expect(screen.getByLabelText("Jour de mensualité")).toBeDisabled();
  expect(lines()[1]).toHaveTextContent("Prochaine");
  click(step); click(step);
  expect(screen.getByText(step)).toBeDisabled();
  expect(screen.getByText(/^Total simulé avec/)).toHaveTextContent("250,25 €");
  expect(screen.getByText(/^Reste simulé/)).toHaveTextContent("0,00 €");
  expect(screen.getByText("Reste à payer").nextElementSibling).toHaveTextContent("250,25 €");
  click("Annuler la dernière mensualité");
  expect(screen.getByText(/^Reste simulé/)).toHaveTextContent("66,75 €");
  expect(screen.getByText(step)).toBeEnabled();
});

it("conserve la progression en pause et confirme avant remise à zéro", () => {
  const { choose, click, step } = schedule();
  choose("Avance fictive", "2500");
  click(step);
  click("Répartir le solde fictif"); click("Répartir le solde fictif");
  click("Réinitialiser le calendrier");
  click("Garder le calendrier");
  expect(screen.getByText(/^Mensualités simulées/)).toHaveTextContent("1 sur 3");
  click("Réinitialiser le calendrier");
  click("Confirmer la remise à zéro");
  expect(screen.getByLabelText("Avance fictive")).toHaveValue("0");
  expect(screen.getByText(/^Reste simulé/)).toHaveTextContent("250,25 €");
  expect(screen.getByText("Annuler la dernière mensualité")).toBeDisabled();
});

it.each([["Profil fictif", "Sacha"], ["Société fictive", "Delta"]])("efface le calendrier au changement de %s", (label, value) => {
  const { choose, click, step } = schedule();
  choose("Jour de mensualité", "31");
  click(step);
  choose(label, value);
  expect(screen.getByLabelText("Jour de mensualité")).toHaveValue("5");
  expect(screen.getByText(/^Mensualités simulées/)).toHaveTextContent("0 sur 3");
});

function insuranceExercise(year = "2026") {
  render(<PortalPractice />);
  const click = (name: string) => fireEvent.click(screen.getByText(name));
  const choose = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  click("Essayer le portail locataire fictif");
  click("Préparer une attestation d’assurance");
  choose("Attestation fictive", year);
  click("Vérifier la pièce");
  click("Contrôler une copie fictive");
  return { choose, click, review: "Relire le contrôle" };
}

it.each(["2026", "2027"])("71 contrôle la date de référence pour la pièce %s", year => {
  const { choose, review } = insuranceExercise(year);
  choose("Objet du contrôle", year === "2026" ? "2027" : "2026");
  expect(screen.getByText(/^Date hors période/)).toBeVisible();
  expect(screen.getByText(review)).toBeDisabled();
  choose("Objet du contrôle", year);
  expect(screen.queryByText(/^Date hors période/)).toBeNull();
  expect(screen.getByText(review)).toBeEnabled();
});

const insuranceFields = ["Titulaire indiqué", "Logement indiqué", "Lisibilité de la copie", "Pages présentes"];

it.each(insuranceFields.flatMap(label => ["1", "2"].map(value => [label, value])))(
  "72–75 bloque %s avec l’écart %s puis permet la correction", (label, value) => {
    const { choose, review, click } = insuranceExercise();
    choose(label, value);
    expect(screen.getByText(review)).toBeDisabled();
    expect(screen.getByText(/^Contrôle au/)).toHaveTextContent("1 anomalie");
    click("Aller à la première erreur de copie");
    expect(screen.getByLabelText(label)).toHaveFocus();
    choose(label, "0");
    expect(screen.getByText(review)).toBeEnabled();
  });

it("76–77 décompte les anomalies cumulées et guide successivement vers chaque champ", () => {
  const { choose, click, review } = insuranceExercise("2027");
  click("Essayer quatre erreurs");
  insuranceFields.forEach((label, index) => {
    expect(screen.getByText(/^Contrôle au/)).toHaveTextContent((5 - index) + " anomalies");
    click("Aller à la première erreur de copie");
    expect(screen.getByLabelText(label)).toHaveFocus();
    choose(label, "0");
  });
  expect(screen.queryByText("Aller à la première erreur de copie")).toBeNull();
  expect(screen.getByText(review)).toBeDisabled();
  choose("Objet du contrôle", "2027");
  expect(screen.getByText(review)).toBeEnabled();
});

it("78 modifie le récapitulatif sans changer la pièce", () => {
  const { click, choose, review } = insuranceExercise();
  click(review);
  expect(screen.getByText(/^Récapitulatif ·/)).toHaveTextContent("Camille · Atlas-L1 · Habitation 2026");
  click("Modifier la copie");
  choose("Pages présentes", "1");
  expect(screen.queryByText("Terminer le contrôle fictif")).toBeNull();
  expect(screen.getByLabelText("Attestation fictive")).toHaveValue("2026");
});

it("79 exige une correction après retour, conserve le contexte et termine sans envoi", () => {
  const { click, choose, review } = insuranceExercise("2027");
  choose("Objet du contrôle", "2027");
  click(review);
  click("Simuler un retour pour copie floue");
  expect(screen.queryByText("Terminer le contrôle fictif")).toBeNull();
  click("Reprendre la correction");
  expect(screen.getByText(review)).toBeDisabled();
  choose("Lisibilité de la copie", "0");
  click(review);
  click("Terminer le contrôle fictif");
  expect(screen.getByText(/^Exercice terminé/)).toBeVisible();
  click("Recommencer le contrôle");
  expect(screen.getByLabelText("Objet du contrôle")).toHaveValue("2026");
  expect(screen.getByText(review)).toBeDisabled();
});

it.each([["Profil fictif", "Sacha"], ["Société fictive", "Delta"]])("80 efface le contrôle au changement de %s", (label, value) => {
  const { click, choose } = insuranceExercise();
  click("Essayer quatre erreurs");
  choose(label, value);
  expect(screen.queryByText(/^Contrôle au/)).toBeNull();
  expect(screen.queryByText("Contrôler une copie fictive")).toBeNull();
});

it("80 conserve les erreurs en pause et les retire au retour à la saisie", () => {
  const { click } = insuranceExercise();
  click("Essayer quatre erreurs");
  click("Préparer une attestation d’assurance");
  click("Revoir l’aperçu 2026");
  expect(screen.getByText(/^Contrôle au/)).toHaveTextContent("4 anomalies");
  click("Retour à la saisie");
  click("Vérifier la pièce");
  expect(screen.getByText(/^Contrôle au/)).toHaveTextContent("0 anomalie");
});

const firstSlot = "14 décembre de 9 h à 11 h";
const spareSlot = "15 décembre de 14 h à 16 h";

function secondVisit(result = "again") {
  visitSimulation("available");
  const click = (name: string) => fireEvent.click(screen.getByText(name));
  const choose = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  click("Simuler la confirmation");
  choose(/Résultat fictif/, result);
  const primary = "Premier choix de passage";
  const backup = "Solution de repli";
  const yes = "Simuler le premier choix disponible";
  const no = "Simuler le premier choix indisponible";
  const confirm = "Confirmer le second passage fictif";
  const issue = "Issue du second passage";
  function book() {
    choose(primary, firstSlot);
    choose(backup, spareSlot);
    click(no);
    click(confirm);
  }
  return { click, choose, primary, backup, yes, no, confirm, issue, book };
}

it("81 rouvre après récidive et permet de la retirer", () => {
  const { click, choose, primary } = secondVisit("fixed");
  expect(screen.queryByLabelText(primary)).toBeNull();
  click("Simuler une récidive");
  choose(primary, firstSlot);
  click("Retirer la récidive");
  expect(screen.getByText(/Ticket fictif résolu/)).toBeVisible();
  click("Simuler une récidive");
  expect(screen.getByLabelText(primary)).toHaveValue("");
});

it.each([["again", "Fuite persistante"], ["missed", "Intervenant absent"]])("82 garde le motif %s", (result, reason) => {
  secondVisit(result);
  expect(screen.getByText(/^Décembre 2026 · Camille ·/)).toHaveTextContent(reason);
});

it("83–84 impose le premier choix et refuse deux créneaux identiques", () => {
  const { choose, primary, backup, yes, no } = secondVisit();
  choose(backup, firstSlot);
  expect(screen.getByText(yes)).toBeDisabled();
  choose(primary, firstSlot);
  expect(screen.getByText(no)).toBeDisabled();
  expect(screen.getByText(/^Choisissez deux dates/)).toBeVisible();
  choose(backup, spareSlot);
  expect(screen.getByText(yes)).toBeEnabled();
});

it("85–86 ne confirme aucune indisponibilité sans alternative", () => {
  const { click, choose, primary, no, confirm, yes } = secondVisit();
  choose(primary, firstSlot);
  click(no);
  expect(screen.queryByText(confirm)).toBeNull();
  click("Revoir mes disponibilités");
  expect(screen.getByLabelText(primary)).toHaveValue(firstSlot);
  click(yes);
  expect(screen.getByText(/^Premier choix proposé/)).toHaveTextContent(firstSlot);
});

it("87 exige la confirmation explicite du repli", () => {
  const { click, choose, primary, backup, no, confirm, issue } = secondVisit();
  choose(primary, firstSlot);
  choose(backup, spareSlot);
  click(no);
  expect(screen.getByText(/^Repli proposé/)).toHaveTextContent(spareSlot);
  expect(screen.queryByLabelText(issue)).toBeNull();
  click(confirm);
  expect(screen.getByText(/^Second passage confirmé/)).toHaveTextContent(spareSlot);
});

it("88 permet de conserver puis annuler sans effacer les préférences", () => {
  const { click, book, issue, primary, backup } = secondVisit();
  book();
  click("Annuler le second passage");
  expect(screen.getByLabelText(issue)).toBeDisabled();
  click("Garder ce passage");
  expect(screen.getByLabelText(issue)).toBeEnabled();
  click("Annuler le second passage");
  click("Confirmer l’annulation du passage");
  expect(screen.getByLabelText(primary)).toHaveValue(firstSlot);
  expect(screen.getByLabelText(backup)).toHaveValue(spareSlot);
  expect(screen.queryByLabelText(issue)).toBeNull();
});

it.each([["fixed", "Ticket clos"], ["again", "Préparer un bilan"], ["missed", "autre date reste"]])(
  "89 affiche le bilan %s et permet de corriger le résultat", (id, message) => {
    const { choose, book, issue } = secondVisit();
    book();
    choose(issue, id);
    expect(screen.getByText(new RegExp(message))).toBeVisible();
    const history = screen.getByLabelText("Historique des deux passages");
    expect(history).toHaveTextContent("8 décembre de 9 h à 11 h");
    expect(history).toHaveTextContent(spareSlot);
    expect(screen.queryByText("Annuler le second passage")).toBeNull();
    choose(issue, "");
    expect(screen.queryByLabelText("Historique des deux passages")).toBeNull();
  });

it.each([["Profil fictif", "Sacha"], ["Société fictive", "Delta"], [/Résultat fictif/, "missed"], [/Réponse fictive/, "other"]] as const)(
  "90 reprend en pause puis efface au changement de %s", (label, value) => {
    const { click, choose, book, issue } = secondVisit();
    book();
    click("Suivre un ticket");
    click("Reprendre la réponse");
    expect(screen.getByLabelText(issue)).toBeVisible();
    choose(label, value);
    expect(screen.queryByLabelText(issue)).toBeNull();
  });

function adjustmentExercise() {
  openTenantSection("Consulter un justificatif");
  const click = (name: string) => fireEvent.click(screen.getByText(name));
  const select = (name: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
  const reason = (value: string) => select(/Motif pour/, value);
  const adjust = (value: string) => select("Correction fictive", value);
  click("Préparer un signalement fictif");
  return { click, select, reason, adjust };
}

it("151 ajoute un versement manquant et préserve le reçu", () => {
  const { click, reason, adjust } = adjustmentExercise();
  click("Mois suivant"); reason("Versement absent"); adjust("2");
  expect(screen.getByText(/^Mois soldé/)).toBeVisible();
  expect(screen.getByText("Reste à payer").nextElementSibling).toHaveTextContent("250,25 €");
  expect(screen.queryByLabelText("Versement à vérifier")).toBeNull();
});

it("152–153 corrige une seule ligne et invalide le choix au changement de ligne", () => {
  const { click, select, reason, adjust } = adjustmentExercise();
  click("Mois précédent"); reason("Montant incorrect"); adjust("1");
  expect(screen.getByText(/^Versements du mois/)).toHaveTextContent("825,25 € après");
  select("Versement à vérifier", "1");
  expect(screen.getByLabelText("Correction fictive")).toHaveValue("");
  adjust("2");
  expect(screen.getByText(/^Octobre 2026 · 12 octobre/)).toHaveTextContent("375,25 €");
  expect(screen.getByText(/^Versements du mois/)).toHaveTextContent("875,25 € après");
});

it.each([["1", "3 novembre"], ["2", "5 novembre"]])("154 décale la date sans effet sur le montant %s", (choice, date) => {
  const { reason, adjust } = adjustmentExercise();
  reason("Date à vérifier"); adjust(choice);
  expect(screen.getByText(/^Novembre 2026 · 4 novembre/)).toHaveTextContent(date);
  expect(screen.getByText(/^Le changement de date/)).toBeVisible();
  expect(screen.getByText(/^Versements du mois/)).toHaveTextContent("850,25 € après");
});

it("155–157 sépare excédent et reste trimestriel et conserve les hypothèses par mois", () => {
  const { click, reason, adjust } = adjustmentExercise();
  reason("Versement absent"); adjust("1");
  expect(screen.getByText(/^Excédent simulé/)).toHaveTextContent("25,00 €");
  click("Mois suivant"); reason("Montant incorrect"); adjust("1");
  expect(screen.getByText(/^Restes simulés/)).toHaveTextContent("275,25 €");
  expect(screen.getByText(/^Excédents simulés/)).toHaveTextContent("25,00 €");
  expect(screen.getByText(/^Hypothèses du trimestre/)).toHaveTextContent("2 sur 2");
  click("Mois précédent");
  expect(screen.getByLabelText("Correction fictive")).toHaveValue("1");
});

it("158 restaure le motif avec son hypothèse puis retire le calcul seul", () => {
  const { click, reason, adjust } = adjustmentExercise();
  reason("Versement absent"); adjust("3"); reason("");
  expect(screen.queryByText(/^Hypothèses du trimestre/)).toBeNull();
  click("Rétablir le signalement de Novembre 2026");
  expect(screen.getByLabelText("Correction fictive")).toHaveValue("3");
  click("Retirer cette hypothèse");
  expect(screen.getByLabelText(/Motif pour/)).toHaveValue("Versement absent");
  expect(screen.queryByText(/^Excédents simulés/)).toBeNull();
});

it("159 invalide une correction au changement de motif et efface après confirmation", () => {
  const { click, reason, adjust } = adjustmentExercise();
  reason("Versement absent"); adjust("2"); reason("Date à vérifier");
  expect(screen.getByLabelText("Correction fictive")).toHaveValue("");
  adjust("1"); click("Effacer les signalements"); click("Conserver");
  expect(screen.getByText(/^Hypothèses du trimestre/)).toBeVisible();
  click("Effacer les signalements"); click("Tout effacer"); reason("Date à vérifier");
  expect(screen.getByLabelText("Correction fictive")).toHaveValue("");
});

it.each([["Société fictive", "Delta"], ["Profil fictif", "Sacha"]])("160 isole les hypothèses pour %s", (name, value) => {
  const { click, reason, select, adjust } = adjustmentExercise();
  reason("Montant incorrect"); adjust("1");
  select(name, value);
  click("Consulter un justificatif"); click("Préparer un signalement fictif"); reason("Montant incorrect");
  expect(screen.getByLabelText("Correction fictive")).toHaveValue("");
  expect(screen.queryByText(/^Restes simulés/)).toBeNull();
});
