import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentProps, ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Notification } from "@/generated/prisma/client";
import { NotificationBell } from "./notification-bell";

const data = vi.hoisted(() => ({
  society: "s", notifications: [] as Notification[], urgentNotifications: [] as Notification[],
  unreadCount: 2, urgentUnreadCount: 0, loadedLimit: 20,
  markRead: vi.fn(), markAllRead: vi.fn(), dismissActionError: vi.fn(),
  actionError: null as { message: string; retry: () => void } | null,
}));
vi.mock("@/providers/society-provider", () => ({ useSociety: () => ({ activeSociety: { id: data.society } }) }));
vi.mock("@/providers/notifications-provider", async original => ({
  ...await original<typeof import("@/providers/notifications-provider")>(),
  useNotifications: () => data,
}));
vi.mock("@/components/ui/dropdown-menu", () => {
  const Box = ({ children }: { children: ReactNode }) => <>{children}</>;
  return { DropdownMenu: Box, DropdownMenuTrigger: Box,
    DropdownMenuContent: ({ children, onKeyDown, onClickCapture }: ComponentProps<"div">) =>
      <div role="menu" onKeyDown={onKeyDown} onClickCapture={onClickCapture}>{children}</div> };
});
import { MARK_ALL_READ_ERROR_MESSAGE } from "@/providers/notifications-provider";

function notice(id: string, patch: Partial<Notification> = {}): Notification {
  return { id, societyId: "s", userId: "u", title: "Avis " + id, type: "WORK_ITEM_ASSIGNED",
    createdAt: new Date("2026-03-28T23:30:00Z"), link: "/a-traiter", message: "Vérifier Atlas",
    isRead: false, readAt: null, ...patch };
}
const button = (name: string) => screen.getByRole("button", { name });
const click = (name: string) => fireEvent.click(button(name));
beforeEach(() => {
  vi.resetAllMocks();
  Object.assign(data, { society: "s", notifications: [notice("a")], urgentNotifications: [],
    unreadCount: 2, urgentUnreadCount: 0, loadedLimit: 20, actionError: null });
  data.markRead.mockResolvedValue(true);
  data.markAllRead.mockResolvedValue(true);
});
afterEach(() => { document.cookie = "active-society-id=;path=/;max-age=0"; });

it("affiche l’heure de Paris et le texte complet sans suivre le lien ni marquer lu", () => {
  render(<NotificationBell />);
  expect(screen.getByText("Vérifier Atlas")).toHaveClass("line-clamp-2");
  click("Détails");
  expect(screen.getByText("Vérifier Atlas")).not.toHaveClass("line-clamp-2");
  expect(screen.getByText(/29\/03\/2026.*00:30:00.*Paris/)).toBeVisible();
  expect(button("Réduire").closest("a")).toBeNull();
  click("Réduire");
  expect(data.markRead).not.toHaveBeenCalled();
});

it("cherche les affectations avant la limite et conserve le raccourci vers l’historique à zéro tâche", () => {
  data.notifications = [...Array.from({ length: 20 }, (_, i) => notice(String(i), { type: "TICKET_REPLY" })), notice("b")];
  render(<NotificationBell />);
  expect(screen.queryByText("Avis b")).toBeNull();
  click("Affectations");
  expect(screen.getByText("Avis b")).toBeVisible();
  expect(screen.getByText("Historique de mes affectations")).toHaveAttribute("href", "/notifications/affectations");
  expect(screen.queryByText("Mes tâches assignées")).toBeNull();
});

it("combine les non-lus et le filtre des affectations sans réduire le compteur des tâches", () => {
  data.notifications.push(notice("b", { isRead: true, link: null }));
  render(<NotificationBell assigned={13} />);
  click("Affectations");
  click("Non lues uniquement");
  expect(button("Non lues uniquement")).toHaveAttribute("aria-pressed", "true");
  expect(screen.queryByText("Avis b")).toBeNull();
  expect(screen.getByRole("link", { name: /Mes tâches assignées/ })).toHaveTextContent("13 tâches");
  expect(screen.queryByText("Tout marquer comme lu")).toBeNull();
});

it("garde une signature à reprendre dans Actions", () => {
  data.notifications = [notice("sign", { type: "DOCUMENT_SIGNED", link: "/documents?signature=1" }),
    notice("ok", { type: "DOCUMENT_SIGNED", link: "/documents" })];
  render(<NotificationBell />);
  click("Actions");
  expect(screen.getByText("Avis sign")).toBeVisible();
  expect(screen.queryByText("Avis ok")).toBeNull();
});

it("fusionne les urgences sans doublon et distingue le total serveur", () => {
  const urgent = notice("rejet", { type: "SEPA_PAYMENT_FAILED" });
  data.notifications = [urgent];
  data.urgentNotifications = [urgent, notice("lu", { type: "INVOICE_OVERDUE", isRead: true })];
  data.urgentUnreadCount = 23;
  render(<NotificationBell />);
  click("Urgent");
  expect(screen.getAllByText("Avis rejet")).toHaveLength(1);
  expect(screen.queryByText("Avis lu")).toBeNull();
  expect(screen.getByText(/Urgences non lues · 1 sur 23/)).toBeVisible();
});

it("lit un seul avis sans ouvrir la tâche et bloque le double clic pendant la réponse", async () => {
  let finish!: (value: boolean) => void;
  data.markRead.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  render(<NotificationBell />);
  expect(button("Marquer comme lu").closest("a")).toBeNull();
  click("Marquer comme lu");
  expect(button("Lecture en cours…")).toBeDisabled();
  click("Lecture en cours…");
  await act(async () => finish(true));
  expect(data.markRead).toHaveBeenCalledExactlyOnceWith("a");
  expect(data.markAllRead).not.toHaveBeenCalled();
});

it("demande confirmation, permet d’annuler et invalide si le nombre change", async () => {
  const page = render(<NotificationBell />);
  click("Tout marquer comme lu");
  click("Annuler");
  expect(data.markAllRead).not.toHaveBeenCalled();
  click("Tout marquer comme lu");
  data.unreadCount++;
  page.rerender(<NotificationBell />);
  expect(screen.queryByText("Confirmer la lecture globale")).toBeNull();
  click("Tout marquer comme lu");
  click("Confirmer la lecture globale");
  await waitFor(() => expect(data.markAllRead).toHaveBeenCalledTimes(1));
});

it("la relance globale repasse par la confirmation et reste bloquée dans un filtre", () => {
  const retry = vi.fn();
  data.actionError = { message: MARK_ALL_READ_ERROR_MESSAGE, retry };
  render(<NotificationBell />);
  click("Réessayer");
  expect(button("Confirmer la lecture globale")).toBeVisible();
  click("Info");
  expect(button("Réessayer")).toBeDisabled();
  expect(screen.queryByText("Confirmer la lecture globale")).toBeNull();
  expect(retry).not.toHaveBeenCalled();
  expect(data.markAllRead).not.toHaveBeenCalled();
});

it("ne présente pas d’ancienne notification quand la société active change", () => {
  const page = render(<NotificationBell />);
  click("Affectations");
  data.society = "autre";
  page.rerender(<NotificationBell />);
  expect(screen.queryByText("Avis a")).toBeNull();
  data.notifications = [notice("nouveau", { societyId: "autre" })];
  page.rerender(<NotificationBell />);
  expect(button("Tout")).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByText("Avis nouveau")).toBeVisible();
});

it("interrompt la lecture si un autre onglet a changé de société", () => {
  render(<NotificationBell />);
  document.cookie = "active-society-id=autre;path=/";
  click("Marquer comme lu");
  expect(data.markRead).not.toHaveBeenCalled();
  expect(screen.queryByText("Avis a")).toBeNull();
});

it("permet la navigation au clavier dans les deux sens", () => {
  render(<NotificationBell />);
  const first = screen.getByRole("link", { name: "Préférences" });
  first.focus();
  fireEvent.keyDown(first, { key: "Tab", shiftKey: true });
  const last = screen.getByText("Voir toutes les notifications");
  expect(last).toHaveFocus();
  fireEvent.keyDown(last, { key: "Tab" });
  expect(first).toHaveFocus();
});
