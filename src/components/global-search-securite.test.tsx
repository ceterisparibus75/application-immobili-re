// @vitest-environment jsdom
/**
 * Recherche globale (audit Codex du 16/12/2026) : historique cloisonné par
 * utilisateur et par société (A205), réponse tardive ignorée (A207).
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GlobalSearch } from "./global-search";
import { clearAllSearchHistory, LEGACY_SEARCH_HISTORY_KEY } from "@/lib/search-history";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

type Deferred = { url: string; signal?: AbortSignal; resolve: (data: unknown[]) => void };
let pending: Deferred[] = [];

function respond(index: number, data: unknown[]) {
  return act(async () => {
    pending[index].resolve(data);
    await Promise.resolve();
  });
}

const result = (id: string, title: string) => ({ id, type: "tenant", title, href: `/locataires/${id}` });

beforeEach(() => {
  vi.useRealTimers();
  push.mockClear();
  localStorage.clear();
  pending = [];
  global.fetch = vi.fn((url: string, init?: RequestInit) => new Promise<Response>((resolve) => {
    pending.push({
      url,
      signal: init?.signal ?? undefined,
      resolve: (data) => resolve({ ok: true, json: () => Promise.resolve({ data }) } as Response),
    });
  })) as never;
});

async function typeAndWait(value: string) {
  vi.useFakeTimers();
  fireEvent.change(screen.getByPlaceholderText(/rechercher immeubles/i), { target: { value } });
  await act(async () => { vi.advanceTimersByTime(300); });
  vi.useRealTimers();
}

describe("A205 — historique de recherche cloisonné", () => {
  it("un résultat ouvert par l'utilisateur A dans la société 1 n'apparaît ni pour B, ni pour A dans la société 2", async () => {
    const { unmount } = render(<GlobalSearch initiallyOpen userId="user-a" societyId="soc-1" />);
    await typeAndWait("dupont");
    await respond(0, [result("t-1", "Jean Dupont")]);
    fireEvent.click(await screen.findByText("Jean Dupont"));
    unmount();

    expect(localStorage.getItem(LEGACY_SEARCH_HISTORY_KEY)).toBeNull();
    expect(localStorage.getItem("mygestia-search-history:user-a:soc-1")).toContain("Jean Dupont");

    const other = render(<GlobalSearch initiallyOpen userId="user-b" societyId="soc-1" />);
    expect(screen.queryByText("Jean Dupont")).not.toBeInTheDocument();
    other.unmount();

    const otherSociety = render(<GlobalSearch initiallyOpen userId="user-a" societyId="soc-2" />);
    expect(screen.queryByText("Jean Dupont")).not.toBeInTheDocument();
    otherSociety.unmount();

    render(<GlobalSearch initiallyOpen userId="user-a" societyId="soc-1" />);
    expect(screen.getByText("Jean Dupont")).toBeInTheDocument();
  });

  it("l'ancienne clé globale est supprimée au chargement et rien n'est affiché", () => {
    localStorage.setItem(LEGACY_SEARCH_HISTORY_KEY, JSON.stringify([
      { id: "t-9", type: "tenant", title: "Locataire d'une autre société", href: "/locataires/t-9", timestamp: 1 },
    ]));
    render(<GlobalSearch initiallyOpen userId="user-a" societyId="soc-1" />);
    expect(localStorage.getItem(LEGACY_SEARCH_HISTORY_KEY)).toBeNull();
    expect(screen.queryByText("Locataire d'une autre société")).not.toBeInTheDocument();
  });

  it("la purge de déconnexion efface tous les historiques", () => {
    localStorage.setItem("mygestia-search-history:user-a:soc-1", "[]");
    localStorage.setItem("mygestia-search-history:user-b:soc-2", "[]");
    localStorage.setItem(LEGACY_SEARCH_HISTORY_KEY, "[]");
    localStorage.setItem("autre-cle", "x");
    clearAllSearchHistory(localStorage);
    expect(localStorage.length).toBe(1);
    expect(localStorage.getItem("autre-cle")).toBe("x");
  });
});

describe("A207 — une recherche plus ancienne ne remplace pas la recherche en cours", () => {
  it("la réponse tardive de « dup » est ignorée après la saisie de « durand »", async () => {
    render(<GlobalSearch initiallyOpen userId="user-a" societyId="soc-1" />);
    await typeAndWait("dup");
    await typeAndWait("durand");
    expect(pending).toHaveLength(2);
    expect(pending[0].signal?.aborted).toBe(true);

    await respond(1, [result("t-2", "Marie Durand")]);
    await respond(0, [result("t-1", "Jean Dupont")]);

    expect(screen.getByText("Marie Durand")).toBeInTheDocument();
    expect(screen.queryByText("Jean Dupont")).not.toBeInTheDocument();
  });
});
