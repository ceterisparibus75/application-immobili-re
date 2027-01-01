import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import Page from "./page";
import { edits, filterPreferences, initialFilters, rebaseDraft, setChannel, type Choice } from "./preference-view";

const { read, save } = vi.hoisted(() => ({ read: vi.fn(), save: vi.fn() }));
vi.mock("@/actions/user-preferences", () => ({ getMyPreferences: read, saveNotificationPreferences: save }));

const base: Choice = { digestFrequency: "daily", notificationPreferences: {} };
const changed = setChannel(base, "WORK_ITEM_ASSIGNED", "inApp", false);
const weekly: Choice = { ...base, digestFrequency: "weekly" };
const ok = (data: Choice) => ({ success: true, data: { ...data, accountId: "u1" } });
const assignment = "Tâche assignée — Application";
const button = (name: string) => screen.getByRole("button", { name });
const submit = () => fireEvent.click(button("Enregistrer les préférences"));
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
async function open() {
  render(<Page />);
  const box = await screen.findByLabelText(assignment);
  fireEvent.click(screen.getByText("Domaine, canal et état"));
  return box;
}
beforeEach(() => {
  vi.resetAllMocks();
  read.mockResolvedValue(ok(base));
  save.mockImplementation(async (choice: Choice) => ok(choice));
});

it("cherche des mots sans accents dans le titre et la description, sans écriture", async () => {
  await open();
  change("Rechercher un réglage", "historique TACHE");
  expect(screen.getAllByRole("checkbox")).toHaveLength(1);
  expect(screen.getByLabelText(assignment)).toBeVisible();
  expect(screen.getByText(/prochains avis/)).toBeVisible();
  expect(read).toHaveBeenCalledTimes(1);
  expect(save).not.toHaveBeenCalled();
});

it("croise domaine et canal et distingue un résultat vide", async () => {
  await open();
  change("Domaine", "maintenance");
  change("Canal", "email");
  expect(screen.getByText(/Aucun réglage/)).toBeVisible();
  fireEvent.click(button("Effacer les filtres"));
  expect(screen.getByLabelText(assignment)).toBeVisible();
  expect(button("Enregistrer les préférences")).toBeDisabled();
});

it("montre les canaux obligatoires cochés sans autoriser leur modification", async () => {
  await open();
  change("État", "mandatory");
  change("Canal", "email");
  for (const box of screen.getAllByRole("checkbox")) {
    expect(box).toBeDisabled();
    expect(box).toHaveAttribute("aria-checked", "true");
    expect(box.getAttribute("aria-label")).toContain("Courriel");
  }
  expect(setChannel(base, "SEPA_PAYMENT_FAILED", "inApp", false)).toEqual(base);
  expect(setChannel(base, "WORK_ITEM_ASSIGNED", "email", false)).toEqual(base);
});

it("garde les changements masqués et permet une annulation ciblée", async () => {
  const box = await open();
  fireEvent.click(box);
  fireEvent.click(screen.getByRole("radio", { name: /Hebdomadaire/ }));
  change("Canal", "email");
  expect(screen.queryByLabelText(assignment)).toBeNull();
  expect(screen.getByText("Modifications en attente (2)")).toBeVisible();
  fireEvent.click(button("Annuler · Fréquence du résumé"));
  expect(screen.getByRole("radio", { name: /Quotidien/ })).toBeChecked();
  submit();
  await screen.findByText(/Préférences enregistrées à/);
  expect(save).toHaveBeenCalledExactlyOnceWith({ ...changed, expected: { ...base, accountId: "u1" } });
});

it("compare les canaux désactivés et modifiés avec les valeurs initiales", () => {
  const select = (state: string) => filterPreferences(base, changed, { ...initialFilters, state }).map(item => item.key);
  expect(select("off")).toEqual(["WORK_ITEM_ASSIGNED"]);
  expect(select("changed")).toEqual(["WORK_ITEM_ASSIGNED"]);
  expect(select("on")).not.toContain("WORK_ITEM_ASSIGNED");
  expect(select("optional")).not.toContain("SEPA_PAYMENT_FAILED");
});

it("annule tout et retire l’avertissement de sortie sans sauvegarde", async () => {
  const box = await open();
  fireEvent.click(box);
  const leaving = () => window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  expect(leaving()).toBe(false);
  fireEvent.click(button("Annuler toutes les modifications"));
  expect(leaving()).toBe(true);
  expect(box).toHaveAttribute("aria-checked", "true");
  expect(save).not.toHaveBeenCalled();
});

it("préserve une nouvelle fréquence d’un autre onglet et attend un deuxième accord", async () => {
  const box = await open();
  fireEvent.click(box);
  read.mockResolvedValue(ok(weekly));
  submit();
  await screen.findByText(/réglages du compte ont changé/);
  expect(save).not.toHaveBeenCalled();
  expect(screen.getByRole("radio", { name: /Hebdomadaire/ })).toBeChecked();
  expect(box).toHaveAttribute("aria-checked", "false");
  submit();
  await screen.findByText(/Préférences enregistrées à/);
  expect(save).toHaveBeenCalledExactlyOnceWith({ ...changed, digestFrequency: "weekly", expected: { ...weekly, accountId: "u1" } });
});

it("si le même réglage est déjà enregistré, ne lance aucune écriture", async () => {
  fireEvent.click(await open());
  read.mockResolvedValue(ok(changed));
  submit();
  await screen.findByText(/déjà dans les réglages/);
  expect(button("Enregistrer les préférences")).toBeDisabled();
  expect(save).not.toHaveBeenCalled();
});

it("conserve un choix contradictoire de fréquence dans le brouillon uniquement", () => {
  const result = rebaseDraft(base, weekly, { ...changed, digestFrequency: "none" });
  expect(result.notificationPreferences).toEqual(changed.notificationPreferences);
  expect(edits({ ...changed, digestFrequency: "none" }, result)).toMatchObject([
    { before: "Aucun résumé", after: "Hebdomadaire (lundi 7 h 30 UTC)" },
  ]);
});

it("ne sauvegarde pas quand la relecture préalable échoue", async () => {
  const box = await open();
  fireEvent.click(box);
  read.mockRejectedValueOnce(new Error("privé"));
  submit();
  expect(await screen.findByRole("alert")).toHaveTextContent("Aucun changement envoyé");
  expect(box).toHaveAttribute("aria-checked", "false");
  expect(save).not.toHaveBeenCalled();
  expect(screen.queryByText(/privé/)).toBeNull();
});

it("bloque les doubles clics pendant la relecture", async () => {
  fireEvent.click(await open());
  let finish!: (result: ReturnType<typeof ok>) => void;
  read.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const submitButton = button("Enregistrer les préférences");
  fireEvent.click(submitButton);
  fireEvent.click(submitButton);
  expect(submitButton).toBeDisabled();
  expect(read).toHaveBeenCalledTimes(2);
  await act(async () => finish(ok(base)));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
});

it("relit sans écrire et détaille les changements même sous un filtre", async () => {
  await open();
  change("Canal", "email");
  read.mockResolvedValue(ok(changed));
  fireEvent.click(button("Relire les réglages"));
  expect(await screen.findByText(/Derniers changements détectés/)).toBeVisible();
  expect(screen.getByText(/Tâche assignée · Application · Activé → Désactivé/)).toBeVisible();
  expect(screen.getByText(/Dernière lecture à/)).toBeVisible();
  expect(button("Enregistrer les préférences")).toBeDisabled();
  expect(save).not.toHaveBeenCalled();
});

it("traite un conflit sous verrou et impose un arbitrage même après une nouvelle lecture", async () => {
  fireEvent.click(await open());
  fireEvent.click(screen.getByRole("radio", { name: /Hebdomadaire/ }));
  const other: Choice = { ...base, digestFrequency: "none" };
  save.mockResolvedValueOnce({ ...ok(other), success: false, outcome: "conflict" });
  submit();
  await screen.findByText(/Deux fréquences différentes/);
  expect(button("Enregistrer les préférences")).toBeDisabled();
  read.mockResolvedValue(ok(other));
  fireEvent.click(button("Relire les réglages"));
  await screen.findByText(/compte inchangés/);
  expect(button("Enregistrer les préférences")).toBeDisabled();
  fireEvent.click(button("Garder mon choix"));
  expect(save).toHaveBeenCalledTimes(1);
  submit();
  await screen.findByText(/Préférences enregistrées à/);
  expect(save).toHaveBeenLastCalledWith({ ...changed, digestFrequency: "weekly", expected: { ...other, accountId: "u1" } });
});

it("reprend la fréquence distante sans perdre le canal local", async () => {
  const box = await open();
  fireEvent.click(box);
  fireEvent.click(screen.getByRole("radio", { name: /Aucun résumé/ }));
  read.mockResolvedValue(ok(weekly));
  submit();
  fireEvent.click(await screen.findByRole("button", { name: "Reprendre celle du compte" }));
  expect(screen.getByRole("radio", { name: /Hebdomadaire/ })).toBeChecked();
  expect(box).toHaveAttribute("aria-checked", "false");
  expect(save).not.toHaveBeenCalled();
});

it("efface le brouillon lors d’un changement de compte", async () => {
  fireEvent.click(await open());
  read.mockResolvedValue({ success: true, data: { ...base, accountId: "u2" } });
  submit();
  await screen.findByText(/Le compte a changé/);
  expect(screen.queryByLabelText(assignment)).toBeNull();
  expect(save).not.toHaveBeenCalled();
});

it("ne confirme pas une nouvelle écriture si le choix était déjà appliqué", async () => {
  fireEvent.click(await open());
  save.mockResolvedValueOnce({ ...ok(changed), outcome: "unchanged" });
  submit();
  await screen.findByText(/Choix déjà enregistrés/);
  expect(screen.queryByText(/Préférences enregistrées à/)).toBeNull();
});

it("isole les types silencieux puis retrouve la tâche en effaçant les autres critères", async () => {
  fireEvent.click(await open());
  change("État", "silent");
  expect(screen.getAllByRole("checkbox")).toHaveLength(1);
  change("Canal", "email");
  expect(screen.queryByLabelText(assignment)).toBeNull();
  fireEvent.click(button("Afficher le réglage des tâches assignées"));
  expect(screen.getByLabelText(assignment)).toHaveAttribute("aria-checked", "false");
  expect(save).not.toHaveBeenCalled();
});
