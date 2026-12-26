import { afterEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { CommercialPortal } from "./dataroom-commercial-portal";
import { CommercialDashboard } from "./dataroom-commercial";

afterEach(() => vi.unstubAllGlobals());
const row = {
  id: "cf441aed-9743-4f34-9631-214c5740dbb8",
  email: "buyer@example.com",
  group: "Buyer",
  active: true,
  viewed: 1,
  downloads: 1,
  contributions: 0,
  lastRequest: new Date(),
  reminders: false,
  delivery: "SENT",
  reminderCount: 0,
  opened: new Date(),
  seconds: 0,
  total: 1,
  seen: 1,
  actions: 1,
  history: [],
  unseen: [],
};
it("attend un accord explicite pour planifier puis arrêter une relance", () => {
  const update = vi.fn();
  const view = render(<CommercialDashboard rows={[row]} rules={[]} update={update} pending={false} />);
  fireEvent.click(screen.getByText("Planifier"));
  expect(update).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("Jours d’inactivité"), { target: { value: "5" } });
  fireEvent.change(screen.getByLabelText("Message joint à l’invitation"), { target: { value: "Bonjour" } });
  fireEvent.click(screen.getByText("Activer la relance automatique"));
  const value = { id: row.id, days: 5, message: "Bonjour" };
  expect(update).toHaveBeenCalledWith({ kind: "followUp", id: row.id, value });
  view.rerender(<CommercialDashboard rows={[row]} rules={[value]} update={update} pending={false} />);
  fireEvent.click(screen.getByText("Désactiver"));
  expect(update).toHaveBeenLastCalledWith({ kind: "followUp", id: row.id, value: null });
});
it("n’affiche aucun lien avant la demande et permet l’effacement", async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ rooms: [{ id: row.id, name: "Résidence", current: false, until: "2099-01-01" }] }),
    )
    .mockResolvedValueOnce(Response.json({ rooms: [] }));
  vi.stubGlobal("fetch", fetcher);
  render(<CommercialPortal token="i-current" headers={{ "x-viewer-token": "test" }} en={false} />);
  expect(fetcher).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Mes dossiers acquéreur"));
  fireEvent.click(screen.getByText("Ajouter ce dossier et afficher ma liste"));
  const link = await screen.findByText("Ouvrir");
  expect(link.getAttribute("href")).toBe("/dataroom/share/i-" + row.id);
  expect(fetcher).toHaveBeenCalledWith(
    "/api/dataroom/i-current/portfolio",
    expect.objectContaining({ headers: { "x-viewer-token": "test", "x-portfolio": "list" } }),
  );
  fireEvent.click(screen.getByText("Effacer ma liste"));
  expect(await screen.findByText("Liste effacée.")).toBeTruthy();
  expect(screen.queryByText("Ouvrir")).toBeNull();
});

it("filtre les invitations actives par groupe et activité sans envoyer de relance", () => {
  const update = vi.fn();
  const other = { ...row, id: "two", email: "visit@example.com", group: "Banque", downloads: 0 };
  render(<CommercialDashboard rows={[row, other]} rules={[]} update={update} pending={false} />);
  fireEvent.change(screen.getByLabelText("Rechercher un invité ou un groupe"), {
    target: { value: "BANQUE" },
  });
  expect(screen.queryByText(row.email)).toBeNull();
  expect(screen.getByText(other.email)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Activité des invités"), { target: { value: "downloaded" } });
  expect(screen.getByText(/Aucune invitation ne correspond/)).toBeTruthy();
  expect(update).not.toHaveBeenCalled();
});
