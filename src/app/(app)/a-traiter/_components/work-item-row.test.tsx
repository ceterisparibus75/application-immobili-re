import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { WorkItemRow, type WorkItemRowData } from "./work-item-row";

const { assign, change, refresh } = vi.hoisted(() => ({ assign: vi.fn(), change: vi.fn(), refresh: vi.fn() }));
vi.mock("@/actions/work-items", () => ({ assignWorkItem: assign, setWorkItemState: change }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const item: WorkItemRowData = {
  itemKey: "ticket_open:1", ticketRevision: "r1", type: "ticket_open", typeLabel: "Ticket",
  title: "Test", subtitle: "Atlas", href: "/tickets/1", urgency: "action",
  dueLabel: null, dueTone: "neutral", amountLabel: null, personalStatus: null, personalReason: null,
  assignmentId: "a1", assignedToName: "Alice", assignedToMe: false,
};
const members = [{ id: "z", name: "Zoé" }, { id: "e", name: "Éric Le-Cœur" }, { id: "a", name: "Alice" }];
const props = { societyId: "s", members, item, canAct: true };
const button = (name: string) => screen.getByRole("button", { name });
const click = (name: string) => fireEvent.click(button(name));
const select = () => screen.getByRole("combobox");
const search = (value: string) => fireEvent.change(screen.getByRole("searchbox"), { target: { value } });
function choose() {
  click("Réassigner");
  fireEvent.change(select(), { target: { value: "e" } });
}
function ignore() {
  click("Autres options de suivi");
  click("Ignorer");
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Brouillon" } });
}
beforeEach(() => {
  vi.resetAllMocks();
  assign.mockResolvedValue({ success: true });
  change.mockResolvedValue({ success: true });
});

it("trie sans modifier les membres et filtre accents, ligature, tiret et ordre des mots", () => {
  render(<WorkItemRow {...props} />);
  click("Réassigner");
  expect(screen.getAllByRole("option").slice(1).map(o => o.textContent)).toEqual(["Alice", "Éric Le-Cœur", "Zoé"]);
  expect(members[0].id).toBe("z");
  search("coeur ERIC le");
  expect(screen.getAllByRole("option")).toHaveLength(2);
  expect(screen.getByText(/1 sur 3/)).toBeVisible();
  search("absent");
  expect(select()).toBeDisabled();
  expect(screen.getByText(/Aucun résultat/)).toBeVisible();
  click("Effacer la recherche");
  expect(screen.getAllByRole("option")).toHaveLength(4);
});

it("rend explicite une liste sans responsable habilité", () => {
  render(<WorkItemRow {...props} members={[]} />);
  click("Réassigner");
  expect(select()).toBeDisabled();
  expect(button("Confirmer")).toBeDisabled();
  expect(screen.queryByRole("searchbox")).toBeNull();
});

it("signale un nom ambigu sans afficher de nouvel identifiant", () => {
  render(<WorkItemRow {...props} members={[...members, { id: "autre-id", name: "Eric Le Coeur" }]} />);
  choose();
  expect(screen.getByRole("alert")).toHaveTextContent("Plusieurs responsables");
  expect(screen.queryByText("autre-id")).toBeNull();
  expect(assign).not.toHaveBeenCalled();
});

it("montre le transfert prévu et invalide le choix quand la recherche change", () => {
  render(<WorkItemRow {...props} />);
  choose();
  expect(screen.getByText(/Responsable actuel/)).toHaveTextContent("Alice");
  expect(screen.getByText(/Attribution prévue/)).toHaveTextContent("Éric");
  search("Zoé");
  expect(select()).toHaveValue("");
  expect(button("Confirmer")).toBeDisabled();
});

it("refuse un choix devenu absent de la liste des habilitations", () => {
  const view = render(<WorkItemRow {...props} />);
  choose();
  view.rerender(<WorkItemRow {...props} members={members.slice(0, 1)} />);
  expect(screen.getByRole("alert")).toHaveTextContent("liste a changé");
  expect(button("Confirmer")).toBeDisabled();
});

it("annule sans trace et restitue le focus au déclencheur", () => {
  render(<WorkItemRow {...props} />);
  choose();
  fireEvent.keyDown(select(), { key: "Escape" });
  expect(button("Réassigner")).toHaveFocus();
  click("Réassigner");
  expect(select()).toHaveValue("");
  click("Annuler");
  expect(assign).not.toHaveBeenCalled();
});

it("ne retire rien avant confirmation et utilise l’occurrence affichée", async () => {
  render(<WorkItemRow {...props} />);
  click("Autres options de suivi");
  click("Retirer l’assignation");
  expect(screen.getByText(/sans responsable/)).toHaveTextContent("Alice");
  click("Annuler");
  expect(assign).not.toHaveBeenCalled();
  click("Autres options de suivi");
  click("Retirer l’assignation");
  click("Confirmer le retrait");
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  expect(assign).toHaveBeenCalledExactlyOnceWith("s", { itemKey: item.itemKey, expectedAssignmentId: "a1", assigneeId: null });
});

it("conserve un motif sur la même occurrence, puis le nettoie après annulation", () => {
  const view = render(<WorkItemRow {...props} />);
  ignore();
  view.rerender(<WorkItemRow {...props} item={{ ...item, dueLabel: "Demain" }} />);
  expect(screen.getByRole("textbox")).toHaveValue("Brouillon");
  expect(screen.getByText(/9\/500/)).toBeVisible();
  click("Annuler");
  click("Autres options de suivi");
  click("Ignorer");
  expect(screen.getByRole("textbox")).toHaveValue("");
  expect(button("Confirmer")).toBeDisabled();
});

it.each([{ societyId: "b" }, { item: { ...item, assignmentId: "a2" } },
  { item: { ...item, ticketRevision: "r2" } }, { canAct: false }])("isole le brouillon lors du changement de contexte %j", update => {
  const view = render(<WorkItemRow {...props} />);
  ignore();
  view.rerender(<WorkItemRow {...props} {...update} />);
  expect(screen.queryByRole("textbox")).toBeNull();
  view.rerender(<WorkItemRow {...props} />);
  expect(screen.queryByDisplayValue("Brouillon")).toBeNull();
  expect(change).not.toHaveBeenCalled();
});

it("bloque les doubles confirmations pendant la réponse", async () => {
  let finish!: (value: {success: boolean}) => void;
  assign.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  render(<WorkItemRow {...props} />);
  choose();
  click("Confirmer");
  expect(button("Annuler")).toBeDisabled();
  expect(select()).toBeDisabled();
  expect(screen.getByRole("status")).toHaveTextContent("en cours");
  click("Confirmer");
  expect(assign).toHaveBeenCalledExactlyOnceWith("s", { itemKey: item.itemKey, expectedAssignmentId: "a1", assigneeId: "e" });
  await act(async () => finish({ success: true }));
  expect(refresh).toHaveBeenCalledTimes(1);
});

it("conserve le motif en cas de réponse interrompue sans nouvelle tentative", async () => {
  change.mockRejectedValueOnce(new Error("privé"));
  render(<WorkItemRow {...props} />);
  ignore();
  click("Confirmer");
  expect(await screen.findByRole("alert")).toHaveTextContent("Rechargez la page");
  expect(screen.getByRole("textbox")).toHaveValue("Brouillon");
  expect(change).toHaveBeenCalledTimes(1);
  expect(refresh).not.toHaveBeenCalled();
  expect(screen.queryByText(/privé/)).toBeNull();
});

it("n’expose aucune commande en lecture seule", () => {
  render(<WorkItemRow {...props} canAct={false} />);
  expect(screen.queryByRole("button")).toBeNull();
});
