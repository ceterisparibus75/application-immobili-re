import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render } from "@testing-library/react";

vi.mock("next/navigation", () => ({ usePathname: () => "/" }));
vi.mock("@/providers/society-provider", () => ({ useSociety: () => ({ activeSociety: null }) }));

async function loadWidget() {
  vi.resetModules();
  vi.stubEnv("NEXT_PUBLIC_ZENDESK_KEY", "cle-test");
  vi.stubEnv("NEXT_PUBLIC_ZENDESK_ENABLED", "true");
  return (await import("./zendesk-widget")).ZendeskWidget;
}

describe("ZendeskWidget — consentement aux cookies", () => {
  beforeEach(() => {
    localStorage.removeItem("cookie-consent");
    document.getElementById("ze-snippet")?.remove();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("ne charge pas le script Zendesk sans consentement", async () => {
    const ZendeskWidget = await loadWidget();
    render(<ZendeskWidget />);
    expect(document.getElementById("ze-snippet")).toBeNull();
  });

  it("ne charge pas le script après un refus", async () => {
    localStorage.setItem("cookie-consent", "rejected");
    const ZendeskWidget = await loadWidget();
    render(<ZendeskWidget />);
    expect(document.getElementById("ze-snippet")).toBeNull();
  });

  it("charge le script dès l'acceptation du bandeau", async () => {
    const ZendeskWidget = await loadWidget();
    render(<ZendeskWidget />);
    expect(document.getElementById("ze-snippet")).toBeNull();

    await act(async () => {
      localStorage.setItem("cookie-consent", "accepted");
      window.dispatchEvent(new Event("cookie-consent-updated"));
    });

    const script = document.getElementById("ze-snippet") as HTMLScriptElement | null;
    expect(script?.src).toContain("static.zdassets.com/ekr/snippet.js?key=cle-test");
  });

  it("efface au chargement le stockage local laissé par Zendesk quand l'accord a été retiré", async () => {
    localStorage.setItem("cookie-consent", "rejected");
    localStorage.setItem("ZD-suid", "x");
    localStorage.setItem("__zlcstore", "y");
    localStorage.setItem("theme", "dark");
    const ZendeskWidget = await loadWidget();
    render(<ZendeskWidget />);
    expect(localStorage.getItem("ZD-suid")).toBeNull();
    expect(localStorage.getItem("__zlcstore")).toBeNull();
    expect(localStorage.getItem("theme")).toBe("dark");
    localStorage.removeItem("theme");
  });
});

it("remplace le compte indisponible par le lien de contact sans requête tierce", async () => {
  vi.resetModules();
  vi.stubEnv("NEXT_PUBLIC_ZENDESK_KEY", "cle-test");
  vi.stubEnv("NEXT_PUBLIC_ZENDESK_ENABLED", "");
  localStorage.setItem("cookie-consent", "accepted");
  document.getElementById("ze-snippet")?.remove();
  const { ZendeskWidget } = await import("./zendesk-widget");
  const { getByRole } = render(<ZendeskWidget />);
  expect(getByRole("link").getAttribute("href")).toBe("/contact#demande");
  expect(document.getElementById("ze-snippet")).toBeNull();
  vi.unstubAllEnvs();
});

it("propose le formulaire si le script ne se charge pas", async () => {
  localStorage.setItem("cookie-consent", "accepted");
  const Widget = await loadWidget();
  const { getByRole } = render(<Widget />);
  await act(async () => { document.getElementById("ze-snippet")!.dispatchEvent(new Event("error")); });
  expect(getByRole("link").getAttribute("href")).toBe("/contact#demande");
  vi.unstubAllEnvs();
});
