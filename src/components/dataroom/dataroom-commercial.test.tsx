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

it("sélectionne uniquement les invitations à relancer, avec un texte par personne", () => {
  const update = vi.fn();
  const offer = { invitationId: "second", amount: 430000, status: "RECEIVED", createdAt: new Date() };
  render(
    <CommercialDashboard
      rows={[row, { ...row, id: "second", email: "bid@example.com" }]}
      offers={[offer]}
      rules={[]}
      update={update}
      pending={false}
    />,
  );
  expect(screen.getByText("Offre reçue")).toBeTruthy();
  expect(screen.queryByLabelText("Sélectionner bid@example.com")).toBeNull();
  fireEvent.click(screen.getByLabelText("Sélectionner " + row.email));
  expect(update).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("Message pour " + row.email), {
    target: { value: "Rendez-vous ?" },
  });
  fireEvent.click(screen.getByText("Planifier 1 relance"));
  expect(update).toHaveBeenCalledWith({
    kind: "schedule",
    values: [{ id: row.id, days: 7, message: "Rendez-vous ?" }],
  });
});

it("ouvre sur demande l’annuaire paginé et trie par échéance sans mettre les liens en favoris", async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        rooms: [
          { id: row.id, name: "Résidence", current: false, until: "2099-01-01" },
          { id: "next", name: "Bureaux", current: false, until: "2098-01-01" },
        ],
        after: row.id,
      }),
    )
    .mockResolvedValueOnce(Response.json({ rooms: [] }));
  vi.stubGlobal("fetch", fetcher);
  render(<CommercialPortal token="i-current" headers={{ "x-viewer-token": "test" }} en={false} />);
  fireEvent.click(screen.getByText("Mes dossiers acquéreur"));
  fireEvent.click(screen.getByText(/Toutes mes invitations/));
  expect((await screen.findAllByText("Ouvrir"))[0].getAttribute("href")).toMatch(/i-next$/);
  fireEvent.change(screen.getByLabelText("Rechercher sur cette page"), { target: { value: "Rési" } });
  expect(screen.getAllByText("Ouvrir")).toHaveLength(1);
  fireEvent.click(screen.getByText("Page suivante"));
  expect(await screen.findByText("Aucune invitation sur cette page.")).toBeTruthy();
  expect(fetcher.mock.calls[1][1].headers).toMatchObject({ "x-portfolio": "sent", "x-after": row.id });
});

it("isole les contacts sans offre sur aucune invitation, sans cumuler les accès d’une adresse", () => {
  const update = vi.fn();
  const rows = [
    { ...row, total: 4, viewed: 2 },
    { ...row, id: "again", email: "BUYER@example.com", group: "Déjà compté", total: 2, viewed: 1 },
    { ...row, id: "other", email: "other@example.com" },
    { ...row, id: "old", active: false, email: "OTHER@example.com" },
    { ...row, id: "low", email: "low@example.com", total: 3 },
    { ...row, id: "empty", email: "empty@example.com", total: 0, viewed: 0 },
  ];
  const props = { rows, rules: [], update, pending: false };
  const offers = [{ invitationId: "old", amount: 12, status: "DECLINED", createdAt: new Date() }];
  const view = render(<CommercialDashboard {...props} offers={offers} />);
  expect(screen.getByText(/sans offre \(1\)/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Activité des invités"), { target: { value: "prospects" } });
  expect(screen.getByText(row.email)).toBeTruthy();
  expect(screen.queryByText("Déjà compté")).toBeNull();
  expect(screen.queryByText("other@example.com")).toBeNull();
  expect(screen.queryByText("low@example.com")).toBeNull();
  expect(screen.queryByText("empty@example.com")).toBeNull();
  view.rerender(<CommercialDashboard {...props} offers={offers} truncated />);
  expect(screen.queryByText(/sans offre/)).toBeNull();
  view.rerender(<CommercialDashboard {...props} offers={null} />);
  expect(screen.queryByText(/sans offre/)).toBeNull();
  expect(update).not.toHaveBeenCalled();
});
