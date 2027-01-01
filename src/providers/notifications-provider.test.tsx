// @vitest-environment jsdom
import React, { useEffect } from "react";
import { act, render, screen, waitFor, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/providers/society-provider", () => ({
  useSociety: vi.fn(),
}));

import { useSociety } from "@/providers/society-provider";
import {
  NotificationsProvider,
  mergeStreamNotifications,
  useNotifications,
} from "./notifications-provider";
import type { Notification } from "@/generated/prisma/client";

const SOCIETY = { id: "soc-1", name: "SCI Test", legalForm: "SCI", siret: null, city: "Paris", isActive: true, logoUrl: null, role: "ADMIN_SOCIETE" };

function makeNotification(id: string, isRead = false): Notification {
  // Objet de test réduit aux champs lus par le fournisseur et ses consommateurs.
  return {
    id,
    type: "BAIL_EXPIRING",
    title: `Notification ${id}`,
    message: "Message",
    isRead,
    link: null,
    createdAt: new Date("2026-12-15T10:00:00Z"),
    societyId: "soc-1",
    userId: "user-1",
  } as Notification;
}

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  static OPEN = 1;
  readyState = 1;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string) {
    FakeEventSource.instances.push(this);
  }
  close() {
    this.readyState = 2;
  }
  emit(data: unknown) {
    this.onmessage?.({ data: JSON.stringify(data) });
  }
}

function Consumer({ name, limit }: { name: string; limit?: number }) {
  const { notifications, unreadCount, requestLimit, markRead } = useNotifications();
  useEffect(() => {
    if (limit) requestLimit(limit);
  }, [limit, requestLimit]);
  return (
    <div data-testid={name}>
      <span data-testid={`${name}-count`}>{unreadCount}</span>
      <span data-testid={`${name}-size`}>{notifications.length}</span>
      {notifications.map((n) => (
        <button key={n.id} onClick={() => void markRead(n.id)}>
          {name}:{n.id}:{n.isRead ? "lue" : "non lue"}
        </button>
      ))}
    </div>
  );
}

function getCalls() {
  return (global.fetch as ReturnType<typeof vi.fn>).mock.calls.filter(
    (c) => !(c[1] as RequestInit | undefined)?.method,
  );
}

describe("NotificationsProvider", () => {
  beforeEach(() => {
  vi.stubGlobal("performance", { getEntriesByType: () => [{nextHopProtocol:"h2"}], now: () => Date.now() });
    FakeEventSource.instances = [];
    vi.stubGlobal("EventSource", FakeEventSource);
    vi.mocked(useSociety).mockReturnValue({
      activeSociety: SOCIETY,
      societies: [SOCIETY],
      setActiveSociety: vi.fn(),
      isLoading: false,
    });
    global.fetch = vi.fn().mockImplementation((url: string, opts?: RequestInit) => {
      if (opts?.method === "PATCH") {
        return Promise.resolve({ ok: true, json: () => Promise.resolve({}) } as Response);
      }
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ data: [makeNotification("a"), makeNotification("b")], meta: { unreadCount: 2 } }),
      } as Response);
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each(["http/1.1", "", undefined])("relit sans monopoliser de connexion, protocole %s", async nextHopProtocol => {
    vi.stubGlobal("performance", { getEntriesByType: () => [{nextHopProtocol}], now: () => Date.now() });
    vi.useFakeTimers({toFake:["setInterval","clearInterval"]});
    try {
      const { unmount } = render(<NotificationsProvider><Consumer name="cloche" /></NotificationsProvider>);
      await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
      expect(FakeEventSource.instances).toHaveLength(0);
      expect(getCalls()).toHaveLength(2);
      unmount();
      await vi.advanceTimersByTimeAsync(30000);
      expect(getCalls()).toHaveLength(2);
    } finally { vi.useRealTimers(); }
  });

  it.each(["h2", "h3"])("conserve le flux partagé en %s", async nextHopProtocol => {
    vi.stubGlobal("performance", { getEntriesByType: () => [{nextHopProtocol}], now: () => Date.now() });
    render(<NotificationsProvider><Consumer name="cloche" /></NotificationsProvider>);
    await waitFor(() => expect(screen.getByTestId("cloche-size").textContent).toBe("2"));
    expect(FakeEventSource.instances).toHaveLength(1);
  });

  it("ne recharge pas la liste de la nouvelle société dans un ancien onglet", async () => {
    render(<NotificationsProvider><Consumer name="cloche" /></NotificationsProvider>);
    await waitFor(() => expect(screen.getByTestId("cloche-size").textContent).toBe("2"));
    document.cookie = "active-society-id=soc-2; path=/";
    try {
      fireEvent(document, new Event("visibilitychange"));
      expect(getCalls()).toHaveLength(1);
    } finally { document.cookie = "active-society-id=; max-age=0; path=/"; }
  });

  it.each(["h2", "h3"])("navigation masquée, confirme %s sur la liste locale uniquement", async protocol => {
    vi.stubGlobal("performance", { getEntriesByType: () => [{nextHopProtocol:""}], now: () => Date.now() });
    let notify!: (url: string, value: string) => void;
    const disconnect = vi.fn();
    vi.stubGlobal("PerformanceObserver", class {
      constructor(cb: (entries: {getEntries: () => unknown[]}) => void) {
        notify = (name, nextHopProtocol) => cb({getEntries: () => [{name, nextHopProtocol, initiatorType:"fetch"}]});
      }
      observe() {}
      disconnect = disconnect;
    });
    const { unmount } = render(<NotificationsProvider><Consumer name="cloche" /></NotificationsProvider>);
    await waitFor(() => expect(screen.getByTestId("cloche-size").textContent).toBe("2"));
    const url = location.origin + "/api/notifications?limit=20";
    notify("https://example.invalid/api/notifications", protocol);
    notify(location.origin + "/api/autre", protocol);
    notify(url, "http/1.1");
    expect(FakeEventSource.instances).toHaveLength(0);
    notify(url, protocol);
    notify(url, protocol);
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(disconnect).toHaveBeenCalled();
    unmount();
    notify(url, protocol);
    expect(FakeEventSource.instances).toHaveLength(1);
  });

  it("lit la liste une seule fois et ouvre un seul flux pour la cloche et la page", async () => {
    render(
      <NotificationsProvider>
        <Consumer name="cloche" />
        <Consumer name="page" limit={100} />
      </NotificationsProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("page-size").textContent).toBe("2"));
    const calls = getCalls();
    expect(calls).toHaveLength(1);
    // La page montée en même temps que la cloche fixe la limite avant la première lecture.
    expect(calls[0][0]).toBe("/api/notifications?limit=100");
    expect(FakeEventSource.instances).toHaveLength(1);
  });

  it("relit une fois avec la limite plus haute quand la page s'ouvre après la cloche", async () => {
    const { rerender } = render(
      <NotificationsProvider>
        <Consumer name="cloche" />
      </NotificationsProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("cloche-size").textContent).toBe("2"));
    rerender(
      <NotificationsProvider>
        <Consumer name="cloche" />
        <Consumer name="page" limit={100} />
      </NotificationsProvider>,
    );
    await waitFor(() => expect(getCalls()).toHaveLength(2));
    expect(getCalls().map((c) => c[0])).toEqual([
      "/api/notifications?limit=20",
      "/api/notifications?limit=100",
    ]);
    expect(FakeEventSource.instances).toHaveLength(1);
  });

  it("une notification marquée lue sur la page l'est aussi dans la cloche", async () => {
    render(
      <NotificationsProvider>
        <Consumer name="cloche" />
        <Consumer name="page" limit={100} />
      </NotificationsProvider>,
    );
    await waitFor(() => screen.getByText("page:a:non lue"));
    fireEvent.click(screen.getByText("page:a:non lue"));
    await waitFor(() => screen.getByText("cloche:a:lue"));
    expect(screen.getByTestId("cloche-count").textContent).toBe("1");
  });

  it("garde le temps réel : une notification reçue par le flux apparaît en tête", async () => {
    render(
      <NotificationsProvider>
        <Consumer name="cloche" />
      </NotificationsProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("cloche-size").textContent).toBe("2"));
    act(() => {
      FakeEventSource.instances[0].emit({ type: "update", notifications: [makeNotification("c")], unreadCount: 3 });
    });
    expect(screen.getByTestId("cloche-count").textContent).toBe("3");
    expect(screen.getAllByRole("button")[0].textContent).toBe("cloche:c:non lue");
  });

  it("ne lit rien sans société active", async () => {
    vi.mocked(useSociety).mockReturnValue({ activeSociety: null, societies: [], setActiveSociety: vi.fn(), isLoading: false });
    render(
      <NotificationsProvider>
        <Consumer name="cloche" />
      </NotificationsProvider>,
    );
    await waitFor(() => expect(global.fetch).not.toHaveBeenCalled());
    expect(FakeEventSource.instances).toHaveLength(0);
  });
});

describe("mergeStreamNotifications", () => {
  it("ajoute en tête les nouvelles, de la plus récente à la plus ancienne, sans doublon ni dépassement", () => {
    const prev = [makeNotification("b"), makeNotification("a")];
    const merged = mergeStreamNotifications(prev, [makeNotification("b"), makeNotification("c"), makeNotification("d")], 3);
    expect(merged.map((n) => n.id)).toEqual(["d", "c", "b"]);
  });
});
