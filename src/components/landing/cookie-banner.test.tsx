// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { CookieBanner } from "./cookie-banner";
import { ManageCookiesButton } from "./manage-cookies-button";

describe("CookieBanner et « Gérer les cookies »", () => {
  beforeEach(() => {
    localStorage.clear();
    global.fetch = vi.fn().mockResolvedValue({ ok: true } as Response);
  });
  afterEach(() => localStorage.clear());

  it("s'affiche tant qu'aucun choix n'est enregistré", () => {
    render(<CookieBanner />);
    expect(screen.getByRole("dialog", { name: "Consentement aux cookies" })).toBeInTheDocument();
  });

  it("reste fermé quand un choix existe, et se rouvre par « Gérer les cookies » avec le choix actuel", async () => {
    localStorage.setItem("cookie-consent", "accepted");
    render(
      <>
        <CookieBanner />
        <ManageCookiesButton />
      </>,
    );
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Gérer les cookies" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText(/Choix actuel : accepté/)).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Refuser" }));
    });
    expect(localStorage.getItem("cookie-consent")).toBe("rejected");
    expect(screen.queryByRole("dialog")).toBeNull();
    const body = JSON.parse((vi.mocked(global.fetch).mock.calls[0][1] as RequestInit).body as string);
    expect(body.decision).toBe("rejected");
  });

  it("un refus puis un nouvel accord enregistre « accepted » et prévient les outils", async () => {
    localStorage.setItem("cookie-consent", "rejected");
    const updated = vi.fn();
    window.addEventListener("cookie-consent-updated", updated);
    render(
      <>
        <CookieBanner />
        <ManageCookiesButton />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Gérer les cookies" }));
    expect(screen.getByText(/Choix actuel : refusé/)).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Accepter" }));
    });
    expect(localStorage.getItem("cookie-consent")).toBe("accepted");
    expect(updated).toHaveBeenCalledTimes(1);
    window.removeEventListener("cookie-consent-updated", updated);
  });
});
