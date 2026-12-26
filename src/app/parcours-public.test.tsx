import { readFileSync } from "node:fs";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import Signup from "@/app/(auth)/signup/page";
import Contact from "@/app/contact/page";
import { PricingPlans } from "@/components/landing/pricing";

const state = vi.hoisted(() => ({ query: new URLSearchParams() }));
vi.mock("next/navigation", () => ({ useSearchParams: () => state.query, useRouter: () => ({}) }));
vi.mock("@/actions/register", () => ({ registerUser: vi.fn() }));
vi.mock("@/app/contact/actions", () => ({
  sendContactEmail: async () => ({ success: false, error: "Échec simulé" }),
}));
vi.mock("@/components/landing/navbar", () => ({ Navbar: () => null }));
vi.mock("@/components/landing/footer", () => ({ Footer: () => null }));
vi.mock("@/components/landing/site-vitrine", () => ({ SiteVitrine: ({ children }: { children: React.ReactNode }) => children }));
afterEach(cleanup);

it("A602 — le lien annuel Pro affiche le total annuel à l’inscription", () => {
  const pricing = render(<PricingPlans />);
  fireEvent.click(screen.getByText("Annuel"));
  const link = pricing.container.querySelector<HTMLAnchorElement>('a[href*="plan=pro"]')!;
  state.query = new URL(link.href).searchParams;
  pricing.unmount();
  const signup = render(<Signup />);
  expect(signup.container.textContent).toContain("790€/an");
  expect(signup.container.textContent).not.toContain("79€/mois");
});

it("A603 — une erreur de transmission conserve le texte saisi", async () => {
  const { container } = render(<Contact />);
  const form = container.querySelector("form")!;
  const message = form.querySelector("textarea")!;
  fireEvent.change(message, { target: { value: "Pouvez-vous me rappeler ?" } });
  await act(async () => { fireEvent.submit(form); });
  expect(screen.getByText("Échec simulé")).toBeTruthy();
  expect(message.value).toBe("Pouvez-vous me rappeler ?");
});

it("A608 — les sources de la vitrine déclenchent IndexNow", () => {
  const workflow = readFileSync(".github/workflows/indexnow.yml", "utf8");
  for (const path of ["src/app/contact/**", "src/app/securite/**", "src/components/landing/**", "src/lib/seo-landings.ts"]) {
    expect(workflow).toContain(`- "${path}"`);
  }
});

it("préremplit une demande de devis sans cocher le consentement ni saisir de coordonnées", () => {
  state.query = new URLSearchParams("offre=dataroom&lots=12&companies=1&storage=20&signatures=3");
  const { container } = render(<Contact />);
  const form = container.querySelector("form")!;
  expect(new FormData(form).get("plan")).toBe("dataroom");
  expect(new FormData(form).get("portfolioSize")).toBe("10-50");
  expect(form.querySelector("textarea")?.value).toContain("20 Go");
  expect(new FormData(form).get("rgpd")).toBeNull();
  expect(new FormData(form).get("email")).toBe("");
  expect(new FormData(form).get("website")).toBe("");
  state.query = new URLSearchParams();
});
