import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Notification } from "@/generated/prisma/client";
import NotificationsPage from "./page";
import { initial, selectInbox } from "./inbox-view";

const state = vi.hoisted(() => ({
  society: "s", notifications: [] as Notification[], urgentNotifications: [] as Notification[],
  urgentUnreadCount: 1, unreadCount: 2, loadedLimit: 100, requestLimit: vi.fn(),
  markRead: vi.fn(), markAllRead: vi.fn(), dismissActionError: vi.fn(),
  actionError: null as null | { message: string; retry: () => void },
}));
vi.mock("@/providers/society-provider", () => ({ useSociety: () => ({ activeSociety: { id: state.society } }) }));
vi.mock("@/providers/notifications-provider", () => ({
  MAX_NOTIFICATIONS_LIMIT: 100, DEFAULT_NOTIFICATIONS_LIMIT: 20,
  MARK_ALL_READ_ERROR_MESSAGE: "échec global", useNotifications: () => state,
}));

function notice(id: string, patch: Partial<Notification> = {}): Notification {
  return { id, title: "Avis " + id, type: "WORK_ITEM_ASSIGNED", message: "Vérifier le compteur",
    societyId: "s", userId: "alice", isRead: false, link: "/a-traiter", readAt: null,
    createdAt: new Date("2026-03-29T21:59:59Z"), ...patch };
}
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const change = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(state, { society: "s", actionError: null, loadedLimit: 100, urgentUnreadCount: 1,
    notifications: [notice("b"), notice("a", { type: "TICKET_REPLY", message: "Réponse Élodie", isRead: true, link: null })],
    urgentNotifications: [notice("hors liste", { type: "SEPA_PAYMENT_FAILED" })] });
});
afterEach(() => { document.cookie = "active-society-id=;path=/;max-age=0"; });

it("combine les mots sans accents entre catégorie, titre et message sans nouvelle requête", () => {
  render(<NotificationsPage />);
  change("Rechercher", "COMPTEUR verifier affectation b");
  expect(screen.getByText("Avis b")).toBeVisible();
  expect(screen.queryByText("Avis a")).toBeNull();
  expect(screen.getByRole("status")).toHaveTextContent("1 sur 2 dans cette liste · 1 à lire");
  expect(state.requestLimit).toHaveBeenCalledExactlyOnceWith(100);
  expect(state.markRead).not.toHaveBeenCalled();
  expect(location.search).toBe("");
});

it("croise lecture, catégorie et accès au dossier, puis réinitialise", () => {
  render(<NotificationsPage />);
  click("Lues");
  change("Catégorie", "TICKET_REPLY");
  change("Accès au dossier", "without");
  expect(screen.getByText("Avis a")).toBeVisible();
  expect(screen.queryByText("Avis b")).toBeNull();
  click("Non lues");
  expect(screen.getByText(/Aucun résultat/)).toBeVisible();
  click("Réinitialiser la vue");
  expect(screen.getByText("Avis b")).toBeVisible();
  expect(screen.getByLabelText("Catégorie")).toHaveValue("");
  expect(screen.getByLabelText("Accès au dossier")).toHaveValue("");
});

it("affiche une urgence non lue hors des cent avis et conserve son lien", () => {
  state.notifications = Array.from({length: 100}, (_, i) => notice(String(i)));
  render(<NotificationsPage />);
  expect(screen.queryByText("Avis hors liste")).toBeNull();
  click(/Urgences non lues/);
  expect(screen.getByText("Avis hors liste").closest("a")).toHaveAttribute("href", "/a-traiter");
  expect(screen.getByText(/20 urgences/)).toBeVisible();
  fireEvent.click(screen.getByTitle("Marquer comme lu"));
  expect(state.markRead).toHaveBeenCalledExactlyOnceWith("hors liste");
});

it("borne les urgences avant le tri inverse et exclut celles déjà lues", () => {
  const urgent = Array.from({length: 21}, (_, i) => notice(String(100 + i), { type: "INVOICE_OVERDUE" }));
  urgent.push(notice("zz", {type:"INVOICE_OVERDUE", isRead:true}), notice("yy"));
  const result = selectInbox([], urgent, { ...initial, view: "urgent", oldest: true });
  expect(result.available).toBe(20);
  expect(result.rows[0].id).toBe("101");
  expect(result.rows.at(-1)?.id).toBe("120");
  expect(urgent[0].id).toBe("100");
});

it.each([
  ["2026-03-29", "2026-03-28T23:00:00Z", "2026-03-29T21:59:59Z", "2026-03-29T22:00:00Z"],
  ["2026-10-25", "2026-10-24T22:00:00Z", "2026-10-25T22:59:59Z", "2026-10-25T23:00:00Z"],
])("respecte les limites parisiennes du %s", (day, first, last, next) => {
  state.notifications = [first, last, next].map((stamp, i) => notice(String(i), { createdAt: new Date(stamp) }));
  render(<NotificationsPage />);
  change("Du (Paris)", day);
  change("Au inclus", day);
  expect(screen.getAllByText(/^Avis /).map(n => n.textContent)).toEqual(["Avis 1", "Avis 0"]);
  expect(screen.queryByText("Avis 2")).toBeNull();
  change("Ordre", "old");
  expect(screen.getAllByText(/^Avis /).map(n => n.textContent)).toEqual(["Avis 0", "Avis 1"]);
});

it("refuse les dates inversées sans présenter une fausse liste vide", () => {
  render(<NotificationsPage />);
  change("Du (Paris)", "2026-01-03");
  change("Au inclus", "2026-01-01");
  expect(screen.getByRole("alert")).toBeVisible();
  expect(screen.queryByText(/Aucun résultat/)).toBeNull();
  expect(screen.queryByText("Avis b")).toBeNull();
});

it("bloque une lecture globale et son nouvel essai pendant la recherche", () => {
  const retry = vi.fn();
  state.actionError = { message: "échec global", retry };
  render(<NotificationsPage />);
  change("Rechercher", "Élodie");
  click("Tout marquer comme lu");
  click("Réessayer");
  expect(state.markAllRead).not.toHaveBeenCalled();
  expect(retry).not.toHaveBeenCalled();
  click("Réinitialiser la vue");
  click("Réessayer");
  expect(retry).toHaveBeenCalledTimes(1);
});

it("réinitialise la recherche et masque les lignes de l’ancienne société", () => {
  const page = render(<NotificationsPage />);
  change("Rechercher", "Élodie");
  state.society = "autre";
  page.rerender(<NotificationsPage />);
  expect(screen.queryByText("Avis a")).toBeNull();
  expect(screen.queryByRole("searchbox")).toBeNull();
  state.notifications = [notice("nouveau", { societyId: "autre" })];
  state.urgentNotifications = [];
  page.rerender(<NotificationsPage />);
  expect(screen.getByRole("searchbox")).toHaveValue("");
  expect(screen.getByText("Avis nouveau")).toBeVisible();
});

it("interrompt la commande si la société active a changé dans un autre onglet", () => {
  render(<NotificationsPage />);
  document.cookie = "active-society-id=autre;path=/";
  click("Tout marquer comme lu");
  expect(state.markAllRead).not.toHaveBeenCalled();
  expect(screen.getByText(/Changement de société/)).toBeVisible();
});

it("garde le tri et les filtres à la réception d’un avis", () => {
  const page = render(<NotificationsPage />);
  click("Non lues");
  change("Ordre", "old");
  state.notifications = [notice("c"), ...state.notifications];
  page.rerender(<NotificationsPage />);
  expect(screen.getAllByText(/^Avis /).map(n => n.textContent)).toEqual(["Avis b", "Avis c"]);
  expect(state.requestLimit).toHaveBeenCalledTimes(1);
});
