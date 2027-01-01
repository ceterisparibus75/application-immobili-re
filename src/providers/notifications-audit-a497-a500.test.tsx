// @vitest-environment jsdom
/**
 * Audit A497-A500 (centre de notifications, 16/12/2026) : scénarios de l'audit rejoués avec
 * le résultat attendu inversé — le défaut ne doit plus se produire. Page, cloche, fournisseur
 * partagé et routes réels ; base simulée en mémoire, aucune requête réseau.
 */
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReadableStream as NodeStream } from "node:stream/web";

type Row = {
  id: string;
  type: string;
  isRead: boolean;
  title: string;
  message: string;
  createdAt: Date;
  userId: string;
  societyId: string;
  link: string | null;
  readAt?: Date | null;
};

type Where = {
  userId?: string;
  societyId?: string;
  isRead?: boolean;
  type?: { in: string[] };
  id?: { in: string[] };
  OR?: Array<{ createdAt: Date | { gt: Date }; id?: { gt: string } }>;
};
type OrderBy = Record<string, "asc" | "desc"> | Array<Record<string, "asc" | "desc">>;

const { db, prefsStore, prefActions } = vi.hoisted(() => {
  // Préférences « en base » (simulées) : relues par getMyPreferences après chaque écriture.
  const prefsStore = {
    digestFrequency: "daily" as "daily" | "weekly" | "none",
    notificationPreferences: {} as Record<string, Record<string, boolean>>,
    failNextWrite: false,
    ignoreNextWrite: false,
  };
  const read = () => ({
    success: true,
    data: {
      accountId: "u1",
      dailyDigestEnabled: prefsStore.digestFrequency === "daily",
      dailyDigestLastSentAt: null,
      weeklyDigestEnabled: prefsStore.digestFrequency === "weekly",
      digestFrequency: prefsStore.digestFrequency,
      notificationPreferences: JSON.parse(JSON.stringify(prefsStore.notificationPreferences)),
    },
  });
  return {
    db: {
      notification: {
        findMany: vi.fn(),
        findFirst: vi.fn(),
        count: vi.fn(),
        updateMany: vi.fn(),
      },
    },
    prefsStore,
    prefActions: {
      getMyPreferences: vi.fn(async () => read()),
      saveNotificationPreferences: vi.fn(
        async (input: { digestFrequency: "daily" | "weekly" | "none"; notificationPreferences: Record<string, Record<string, boolean>> }) => {
          if (prefsStore.failNextWrite) {
            prefsStore.failNextWrite = false;
            return { success: false, error: "Erreur lors de l'enregistrement des préférences" };
          }
          if (prefsStore.ignoreNextWrite) prefsStore.ignoreNextWrite = false;
          else {
            prefsStore.digestFrequency = input.digestFrequency;
            prefsStore.notificationPreferences = JSON.parse(JSON.stringify(input.notificationPreferences));
          }
          return read();
        },
      ),
      toggleDailyDigest: vi.fn(),
    },
  };
});

vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/actions/user-preferences", () => prefActions);
vi.mock("@/providers/society-provider", () => ({ useSociety: () => ({ activeSociety: { id: "s" } }) }));
vi.mock("@/lib/api-society", () => ({
  requireActiveSocietyRouteContext: async () => ({ societyId: "s", userId: "u" }),
}));
vi.mock("next/server", () => ({
  NextResponse: class {
    constructor(public body: unknown) {}
    static json(data: unknown) {
      return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(data)) };
    }
  },
}));
// Menu déroulant toujours ouvert pour lire la cloche.
vi.mock("@/components/ui/dropdown-menu", () => {
  const Box = ({ children }: { children: React.ReactNode }) => <>{children}</>;
  return { DropdownMenu: Box, DropdownMenuContent: Box, DropdownMenuTrigger: Box };
});
vi.mock("next/link", () => ({
  default: (props: React.ComponentProps<"a">) => <a {...props} />,
}));

import { NotificationsProvider, mergeStreamNotifications } from "@/providers/notifications-provider";
import { NotificationBell } from "@/components/notifications/notification-bell";
import NotificationsPage from "@/app/(app)/notifications/page";
import PreferencesPage from "@/app/(app)/notifications/preferences/page";
import { GET, PATCH } from "@/app/api/notifications/route";
import { GET as STREAM } from "@/app/api/notifications/stream/route";
import type { Notification } from "@/generated/prisma/client";

const item = (i: number, urgent = false, read = false): Row => ({
  id: String(i).padStart(3, "0"),
  type: urgent ? "SEPA_PAYMENT_FAILED" : "PAYMENT_RECEIVED",
  isRead: read,
  title: "Avis " + i,
  message: "Message",
  createdAt: new Date(Date.UTC(2026, 1, 1, 0, i)),
  userId: "u",
  societyId: "s",
  link: null,
});

let rows: Row[];
let patchStatus: number;

function matches(r: Row, where: Where): boolean {
  if (where.userId && r.userId !== where.userId) return false;
  if (where.societyId && r.societyId !== where.societyId) return false;
  if (where.isRead !== undefined && r.isRead !== where.isRead) return false;
  if (where.type && !where.type.in.includes(r.type)) return false;
  if (where.id && !where.id.in.includes(r.id)) return false;
  if (where.OR) {
    return where.OR.some((cond) => {
      if (cond.createdAt instanceof Date) {
        return r.createdAt.getTime() === cond.createdAt.getTime() && (!cond.id || r.id > cond.id.gt);
      }
      return r.createdAt.getTime() > cond.createdAt.gt.getTime();
    });
  }
  return true;
}

function sortRows(list: Row[], orderBy: OrderBy): Row[] {
  const keys = Array.isArray(orderBy) ? orderBy : [orderBy];
  return [...list].sort((a, b) => {
    for (const key of keys) {
      const [field, dir] = Object.entries(key)[0] as ["createdAt" | "id", "asc" | "desc"];
      const av = field === "createdAt" ? a.createdAt.getTime() : a.id;
      const bv = field === "createdAt" ? b.createdAt.getTime() : b.id;
      if (av < bv) return dir === "asc" ? -1 : 1;
      if (av > bv) return dir === "asc" ? 1 : -1;
    }
    return 0;
  });
}

let fetcher: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.stubGlobal("performance", { getEntriesByType: () => [{nextHopProtocol:"h2"}], now: () => Date.now() });
  vi.stubGlobal("ReadableStream", NodeStream);
  vi.stubGlobal(
    "EventSource",
    class {
      static OPEN = 1;
      readyState = 1;
      close() {}
    },
  );
  rows = [];
  patchStatus = 503;
  prefsStore.digestFrequency = "daily";
  prefsStore.notificationPreferences = {};
  prefsStore.failNextWrite = false;
  prefsStore.ignoreNextWrite = false;
  prefActions.getMyPreferences.mockClear();
  prefActions.saveNotificationPreferences.mockClear();
  db.notification.findMany.mockImplementation(
    async ({ where, orderBy, take }: { where: Where; orderBy: OrderBy; take: number }) =>
      sortRows(rows.filter((r) => matches(r, where)), orderBy).slice(0, take).map((r) => ({ ...r })),
  );
  db.notification.findFirst.mockImplementation(
    async ({ where, orderBy }: { where: Where; orderBy: OrderBy }) =>
      sortRows(rows.filter((r) => matches(r, where)), orderBy)[0] ?? null,
  );
  db.notification.count.mockImplementation(async ({ where }: { where: Where }) => rows.filter((r) => matches(r, where)).length);
  db.notification.updateMany.mockImplementation(async ({ where }: { where: Where }) => {
    const hit = rows.filter((r) => matches(r, where));
    hit.forEach((r) => (r.isRead = true));
    return { count: hit.length };
  });
  fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "PATCH") {
      if (patchStatus !== 200) return { ok: false, status: patchStatus, json: async () => ({}) };
      return PATCH({ json: async () => JSON.parse(String(init.body)) } as never);
    }
    return GET({ url: "http://local" + url } as never);
  });
  vi.stubGlobal("fetch", fetcher);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("A497 — préférences de notification (décision du 16/12/2026 : réglages construits)", () => {
  it("enregistre le résumé hebdomadaire et le refus d'un type, les relit et les retrouve au remontage", async () => {
    const page = render(<PreferencesPage />);
    const weekly = await screen.findByRole("radio", { name: "Hebdomadaire (lundi 7 h 30 UTC)" });
    expect((screen.getByRole("radio", { name: "Quotidien (7 h 30 UTC)" }) as HTMLInputElement).checked).toBe(true);
    const ticket = screen.getByRole("checkbox", { name: "Nouveau ticket locataire — Application" });
    expect(ticket.getAttribute("aria-checked")).toBe("true");

    fireEvent.click(weekly);
    fireEvent.click(ticket);
    fireEvent.click(screen.getByText("Enregistrer les préférences"));
    await screen.findByText(/Préférences enregistrées à/);
    expect(prefActions.saveNotificationPreferences).toHaveBeenCalledWith({
      expected: { accountId: "u1", digestFrequency: "daily", notificationPreferences: {} },
      digestFrequency: "weekly",
      notificationPreferences: { TICKET_CREATED: { inApp: false } },
    });

    page.unmount();
    render(<PreferencesPage />);
    expect(((await screen.findByRole("radio", { name: "Hebdomadaire (lundi 7 h 30 UTC)" })) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByRole("checkbox", { name: "Nouveau ticket locataire — Application" }).getAttribute("aria-checked")).toBe("false");
  });

  it("présente les alertes obligatoires cochées et non modifiables", async () => {
    render(<PreferencesPage />);
    const sepa = await screen.findByRole("checkbox", { name: "Prélèvement SEPA rejeté — Application" });
    expect(sepa.getAttribute("aria-checked")).toBe("true");
    expect((sepa as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Obligatoire : Impayé à traiter")).toBeTruthy();
  });

  it("n'affiche aucune confirmation si l'enregistrement échoue", async () => {
    prefsStore.failNextWrite = true;
    render(<PreferencesPage />);
    fireEvent.click(await screen.findByRole("radio", { name: "Aucun résumé" }));
    fireEvent.click(screen.getByText("Enregistrer les préférences"));
    await screen.findByText(/Les préférences n'ont pas été enregistrées/);
    expect(screen.queryByText(/Préférences enregistrées/)).toBeNull();
    expect(prefsStore.digestFrequency).toBe("daily");
  });

  it("n'affiche aucune confirmation si la valeur relue diffère du choix", async () => {
    prefsStore.ignoreNextWrite = true;
    render(<PreferencesPage />);
    fireEvent.click(await screen.findByRole("radio", { name: "Aucun résumé" }));
    fireEvent.click(screen.getByText("Enregistrer les préférences"));
    await screen.findByText(/L'enregistrement n'a pas été confirmé/);
    expect(screen.queryByText(/Préférences enregistrées/)).toBeNull();
  });
});

describe("A497 — lecture des préférences impossible", () => {
  it("signale l'échec et ne propose pas d'enregistrer des valeurs par défaut", async () => {
    prefActions.getMyPreferences.mockResolvedValueOnce({ success: false, error: "Utilisateur introuvable" } as never);
    render(<PreferencesPage />);
    await screen.findByText(/Impossible de lire vos préférences enregistrées/);
    expect(screen.queryByRole("radio", { name: "Aucun résumé" })).toBeNull();
    expect((screen.getByText("Enregistrer les préférences").closest("button") as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("Ouverture des notifications", () => {
  const link = "/charges/suivi-annuel?year=2025&buildingId=b1&rappel=2026-09-30";

  it.each([NotificationBell, NotificationsPage])("rend le message cliquable même après lecture dans %s", async (View) => {
    rows = [{ ...item(1), link }];
    patchStatus = 200;
    render(<NotificationsProvider><View /></NotificationsProvider>);
    const message = await screen.findByText("Message");
    const anchor = message.closest("a");
    expect(anchor?.getAttribute("href")).toBe(link);
    anchor?.addEventListener("click", e => e.preventDefault());
    await act(async () => fireEvent.click(message));
    expect(rows[0]?.isRead).toBe(true);
    expect(screen.getByText("Message").closest("a")?.getAttribute("href")).toBe(link);
  });

  it("permet de marquer comme lu sans suivre le lien", async () => {
    rows = [{ ...item(1), link }];
    patchStatus = 200;
    render(<NotificationsProvider><NotificationsPage /></NotificationsProvider>);
    const button = await screen.findByTitle("Marquer comme lu");
    expect(button.closest("a")).toBeNull();
    await act(async () => fireEvent.click(button));
    expect(rows[0]?.isRead).toBe(true);
  });
});

describe("A498 — refus du serveur lors de la lecture marquée", () => {
  it("garde les indicateurs non lus après deux refus HTTP 503, signale l'erreur, puis réconcilie au nouvel essai", async () => {
    rows = [item(1), item(2)];
    render(
      <NotificationsProvider>
        <NotificationsPage />
      </NotificationsProvider>,
    );
    await screen.findByText("2 non lues");

    await act(async () => fireEvent.click(screen.getByText("Avis 1")));
    expect(screen.getByText("2 non lues")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("n'a pas pu être marquée comme lue");

    await act(async () => fireEvent.click(screen.getByText("Tout marquer comme lu")));
    expect(screen.getByText("2 non lues")).toBeTruthy();
    expect(screen.getAllByTitle("Marquer comme lu")).toHaveLength(2);
    expect(screen.getByRole("alert").textContent).toContain("n'ont pas pu être marquées comme lues");
    expect(rows.filter((r) => !r.isRead)).toHaveLength(2);

    // Le serveur répond de nouveau : « Réessayer » rejoue « Tout marquer comme lu ».
    patchStatus = 200;
    await act(async () => fireEvent.click(screen.getByText("Réessayer")));
    await waitFor(() => expect(screen.queryByText("2 non lues")).toBeNull());
    expect(screen.queryAllByTitle("Marquer comme lu")).toHaveLength(0);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(rows.filter((r) => !r.isRead)).toHaveLength(0);
  });

  it("prend le compteur relu par le serveur après une lecture confirmée", async () => {
    rows = [item(1), item(2)];
    patchStatus = 200;
    render(
      <NotificationsProvider>
        <NotificationsPage />
      </NotificationsProvider>,
    );
    await screen.findByText("2 non lues");
    // Une troisième notification arrive côté serveur entre-temps.
    rows.push(item(3));
    await act(async () => fireEvent.click(screen.getByText("Avis 1")));
    await screen.findByText("2 non lues");
    expect(rows.find((r) => r.id === "001")?.isRead).toBe(true);
  });
});

describe("A499 — filtre « Urgent » de la cloche", () => {
  it("affiche la seule alerte de rejet SEPA, 21e de la liste, cloche seule", async () => {
    rows = [item(1, true), ...Array.from({ length: 20 }, (_, i) => item(i + 2, false, true))];
    render(
      <NotificationsProvider>
        <NotificationBell />
      </NotificationsProvider>,
    );
    await screen.findByText("Avis 21");
    expect(screen.queryByText("Avis 1")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Urgent" }));
    expect(screen.queryByText("Aucune notification urgent")).toBeNull();
    expect(screen.getByText("Avis 1")).toBeTruthy();
    // Cloche rouge : l'alerte urgente non lue est comptée même hors des 20 premières.
    expect(screen.getByLabelText("Notifications").querySelector(".bg-destructive")).not.toBeNull();
  });

  it("affiche l'alerte dans la cloche quand la page /notifications est aussi ouverte", async () => {
    rows = [item(1, true), ...Array.from({ length: 20 }, (_, i) => item(i + 2, false, true))];
    render(
      <NotificationsProvider>
        <NotificationBell />
        <NotificationsPage />
      </NotificationsProvider>,
    );
    await waitFor(() => expect(screen.getAllByText("Avis 1")).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: "Urgent" }));
    expect(screen.queryByText("Aucune notification urgent")).toBeNull();
    expect(screen.getAllByText("Avis 1")).toHaveLength(2);
    expect(screen.getAllByText("1 non lue")).toHaveLength(2);
  });
});

describe("A499 — « Urgent » = urgences non lues seulement (décision du 16/12/2026)", () => {
  it("n'affiche pas une urgence déjà lue ; une urgence lue depuis la cloche quitte le filtre", async () => {
    patchStatus = 200;
    rows = [item(1, true, true), item(2, true), ...Array.from({ length: 20 }, (_, i) => item(i + 3, false, true))];
    render(
      <NotificationsProvider>
        <NotificationBell />
      </NotificationsProvider>,
    );
    await screen.findByText("Avis 22");
    fireEvent.click(screen.getByRole("button", { name: "Urgent" }));
    expect(screen.getByText("Avis 2")).toBeTruthy();
    expect(screen.queryByText("Avis 1")).toBeNull();
    await act(async () => fireEvent.click(screen.getByText("Avis 2")));
    await screen.findByText("Aucune notification urgent");
  });
});

describe("A500 — flux temps réel", () => {
  async function openStream(lastEventId?: string) {
    const controller = new AbortController();
    const headers = new Headers(lastEventId ? { "last-event-id": lastEventId } : {});
    const res = (await STREAM({ signal: controller.signal, headers } as never)) as unknown as { body: NodeStream<Uint8Array> };
    const reader = res.body.getReader();
    const events: Array<{ id: string | null; data: { type: string; notifications?: Notification[] } }> = [];
    void (async () => {
      for (;;) {
        const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
        if (done || !value) return;
        const text = new TextDecoder().decode(value);
        const data = text.match(/^data: (.*)$/m)?.[1];
        if (data) events.push({ id: text.match(/^id: (.*)$/m)?.[1] ?? null, data: JSON.parse(data) });
      }
    })();
    return { controller, events };
  }

  it("le premier relevé sans nouvelle notification ne renvoie pas les plus anciennes ; la liste reste 40 à 21", async () => {
    vi.useFakeTimers();
    rows = Array.from({ length: 40 }, (_, i) => item(i + 1, i + 1 === 21));
    const initial = (await (await GET({ url: "http://local/api/notifications?limit=20" } as never)).json()).data as Notification[];
    expect(initial[0].id).toBe("040");

    const { controller, events } = await openStream();
    await vi.advanceTimersByTimeAsync(30_001);
    const updates = events.filter((e) => e.data.type === "update");
    expect(updates).toHaveLength(0);

    const incoming = updates.flatMap((e) => e.data.notifications ?? []);
    const merged = mergeStreamNotifications(initial, incoming, 20);
    expect(merged.map((n) => n.id)).toEqual(initial.map((n) => n.id));
    expect(merged.some((n) => n.id === "021")).toBe(true);

    // Une nouvelle notification arrive : seule elle est transmise, en tête après fusion.
    rows.push(item(41));
    await vi.advanceTimersByTimeAsync(30_000);
    const next = events.filter((e) => e.data.type === "update");
    expect(next).toHaveLength(1);
    expect(next[0].data.notifications?.map((n) => n.id)).toEqual(["041"]);
    expect(mergeStreamNotifications(initial, next[0].data.notifications ?? [], 20)[0].id).toBe("041");
    controller.abort();
  });

  it("reprend au curseur transmis à la reconnexion (Last-Event-ID)", async () => {
    vi.useFakeTimers();
    rows = Array.from({ length: 5 }, (_, i) => item(i + 1));
    const first = await openStream();
    await vi.advanceTimersByTimeAsync(0);
    const lastId = first.events.at(-1)?.id;
    expect(lastId).toBe(`${item(5).createdAt.toISOString()}|005`);
    first.controller.abort();

    // Pendant la coupure : une notification créée au même instant que la dernière connue
    // (identifiant supérieur) et une plus récente.
    rows.push({ ...item(5), id: "005b" }, item(6));
    const second = await openStream(lastId ?? undefined);
    await vi.advanceTimersByTimeAsync(30_001);
    const updates = second.events.filter((e) => e.data.type === "update");
    expect(updates.flatMap((e) => e.data.notifications ?? []).map((n) => n.id)).toEqual(["005b", "006"]);
    second.controller.abort();
  });

  it("un curseur mal formé est ignoré : reprise à la dernière notification", async () => {
    vi.useFakeTimers();
    rows = Array.from({ length: 3 }, (_, i) => item(i + 1));
    const { controller, events } = await openStream("pas-une-date|x");
    await vi.advanceTimersByTimeAsync(30_001);
    expect(events.filter((e) => e.data.type === "update")).toHaveLength(0);
    expect(events[0].id).toBe(`${item(3).createdAt.toISOString()}|003`);
    controller.abort();
  });

  it("fusion : par identifiant, triée par date décroissante, puis limitée", () => {
    const initial = Array.from({ length: 20 }, (_, i) => item(40 - i)) as unknown as Notification[];
    const oldest = Array.from({ length: 10 }, (_, i) => item(i + 1)) as unknown as Notification[];
    const merged = mergeStreamNotifications(initial, oldest, 20);
    expect(merged.map((n) => n.id)).toEqual(initial.map((n) => n.id));
    // Version connue conservée (état de lecture local).
    const read = { ...initial[0], isRead: true } as Notification;
    expect(mergeStreamNotifications([read], [initial[0]], 20)[0].isRead).toBe(true);
  });
});

it("la cloche ouvre les tâches affectées et retire le lien quand elles sont terminées", async () => {
  rows = [];
  const view = render(<NotificationsProvider><NotificationBell assigned={2} /></NotificationsProvider>);
  const link = await screen.findByRole("link", { name: /Mes tâches assignées/ });
  expect(link.getAttribute("href")).toBe("/a-traiter?volet=assignees");
  expect(link.textContent).toContain("2 tâches vous sont assignées");
  expect(screen.queryByText("Aucune notification")).toBeNull();
  view.rerender(<NotificationsProvider><NotificationBell assigned={0} /></NotificationsProvider>);
  expect(screen.queryByText("Mes tâches assignées")).toBeNull();
});

it("L06 · ouvrir un avis individuel laisse le compteur de tâches intact", async () => {
  const link = "/a-traiter?volet=assignees&affectation=attribution1";
  rows = [{ ...item(1), type: "WORK_ITEM_ASSIGNED", link, title: "Nouvelle tâche assignée" }];
  patchStatus = 200;
  render(<NotificationsProvider><NotificationBell assigned={13} /></NotificationsProvider>);
  const anchor = (await screen.findByText("Nouvelle tâche assignée")).closest("a");
  expect(anchor?.getAttribute("href")).toBe(link);
  anchor?.addEventListener("click", event => event.preventDefault());
  await act(async () => fireEvent.click(anchor!));
  expect(rows[0].isRead).toBe(true);
  expect(screen.getByRole("link", { name: /Mes tâches assignées/ }).textContent).toContain("13 tâches");
});
