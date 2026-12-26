import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { TransactionDemo } from "./transaction-demo";
import { SolutionSimulator } from "./solution-simulator";
import { contactDefaults, contactLink, managementPlan, validNumbers } from "./solution-quote";

afterEach(cleanup);

it("simule les droits du visiteur, une offre et une clôture sans transmettre de données", () => {
  render(<TransactionDemo />);
  const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  click("Banque");
  click("Simuler l’invitation");
  expect(screen.queryByText("État locatif")).toBeNull();
  click("Simuler le code et la signature");
  expect(screen.getByText("État locatif")).toBeTruthy();
  expect(screen.queryByText("Baux commerciaux")).toBeNull();
  click("Voir les offres du vendeur");
  expect(screen.getByRole("button", { name: "Simuler la clôture" })).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByText("Foncière du Parc"));
  click("Simuler la clôture");
  expect(screen.getByText(/retenu l’offre de Foncière du Parc/)).toBeTruthy();
  click("Recommencer");
  expect(screen.getByRole("button", { name: "Acquéreur" }).getAttribute("aria-pressed")).toBe("true");
  click("Simuler l’invitation");
  expect(screen.queryByText("État locatif")).toBeNull();
});

const needs = { companies: 1, lots: 20, storage: 125, signatures: 37 };

it.each([
  [20, 1, "Starter"],
  [21, 1, "Pro"],
  [50, 3, "Pro"],
  [51, 1, "Enterprise"],
  [1, 2, "Pro"],
  [1, 4, "Enterprise"],
] as const)("recommande un abonnement par volume maximal de %i lots dans %i sociétés", (lots, companies, plan) => {
  expect(managementPlan({ ...needs, lots, companies })).toBe(plan);
});

it("n’accepte que des besoins chiffrés et des formules prévues", () => {
  const read = (query: string) => contactDefaults(new URLSearchParams(query));
  expect(read("offre=__proto__")).toBeNull();
  expect(read("offre=marque&lots=<script>&companies=2&storage=10&signatures=3")?.message).not.toContain("<script>");
  expect(read("offre=marque&lots=1&companies=1&storage=10&signatures=-1")?.message).not.toContain("-1");
  expect(validNumbers({ ...needs, signatures: 0.5 })).toBe(false);
  expect(validNumbers({ ...needs, lots: 100001 })).toBe(false);
  const params = new URL(contactLink("gestion", needs), "https://example.invalid").searchParams;
  expect(contactDefaults(params)).toMatchObject({ plan: "starter", portfolio: "10-50" });
});

it("distingue l’ordre de grandeur des suppléments renseignés et omet les coûts dans le lien", () => {
  const { container } = render(<SolutionSimulator />);
  const change = (name: RegExp, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
  change(/Votre besoin/, "transfert");
  change(/Stockage total/, "10");
  change(/Enveloppes de signature/, "20");
  change(/HT par enveloppe/, "1.5");
  change(/HT par Go/, "0.2");
  const content = () => container.textContent?.replace(/\s/g, " ");
  expect(content()).toContain("41 € à 61 €");
  expect(content()).toContain("492 € à 732 €");
  const url = new URL(
    screen.getByRole("link", { name: /Préparer ma demande/ }).getAttribute("href")!,
    "https://example.invalid",
  );
  expect(url.searchParams.get("signatures")).toBe("20");
  expect(url.search).not.toContain("1.5");
  expect(url.search).not.toContain("0.2");
  change(/Votre besoin/, "marque");
  expect(content()).toContain("Sur devis");
  expect(content()).not.toContain("41 €");
  change(/Stockage total/, "-1");
  expect(screen.queryByRole("link", { name: /Préparer ma demande/ })).toBeNull();
});
