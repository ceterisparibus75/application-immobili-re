import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import BulkImportPage from "../../import/en-masse/page";
import { importEntities, parseImportFileAction } from "@/actions/import";
import { plans } from "@/components/landing/data";
import { PLANS } from "@/lib/stripe";
import { exercises, reconcile, samplePlans } from "./portfolio-practice";

vi.mock("@/lib/env", () => ({ env: {} }));
vi.mock("@/providers/society-provider", () => ({ useSociety: () => ({ activeSociety: { id: "demo" } }) }));
vi.mock("@/components/ui/confirm-dialog", () => ({ useConfirm: () => vi.fn() }));
vi.mock("@/actions/import", () => ({ importEntities: vi.fn(), parseImportFileAction: vi.fn() }));

it.each(exercises)("réconcilie $title dans chaque société", ({ ledger, rows, advice }) => {
  const report = reconcile(ledger, rows);
  expect(report.some(item => !item.ok)).toBe(Boolean(advice));
  expect(reconcile(ledger, [...ledger].reverse()).every(item => item.ok && item.delta === 0)).toBe(true);
});

it("détecte deux erreurs même si le total reste juste", () => {
  const { ledger, rows } = exercises[4];
  expect(reconcile(ledger, rows).map(item => item.delta)).toEqual([0, 85025, -85025]);
  expect(reconcile(ledger, [ledger[1], ...ledger.slice(1)])[0].ok).toBe(false);
  expect(reconcile(exercises[3].ledger, exercises[3].rows)[0].delta).toBe(-25);
});

it("vérifie la grille de simulation sans service de vente", () => {
  for (const plan of samplePlans) {
    expect(plans.find(item => item.name === plan.name)?.price).toBe(plan.price);
    expect(Object.values(PLANS)).toContainEqual(expect.objectContaining({
      name: plan.name, maxUsers: plan.users, maxLots: plan.lots, maxSocieties: plan.companies,
    }));
  }
});

it("guide depuis Import en masse sans lancer d’import", () => {
  render(<BulkImportPage />);
  fireEvent.click(screen.getByText("Essayer une reprise fictive"));
  const scenario = screen.getByLabelText(/Exemple à vérifier/);
  fireEvent.change(scenario, { target: { value: "1" } });
  expect(screen.queryByText(/Simulation ·/)).toBeNull();
  fireEvent.click(screen.getByText("Appliquer la correction fictive"));
  expect(screen.getByText(/Starter · 19/)).toBeVisible();
  const users = screen.getByLabelText(/Utilisateurs fictifs/);
  fireEvent.change(users, { target: { value: "3" } });
  expect(screen.getByText(/Pro · 79/)).toBeVisible();
  fireEvent.change(users, { target: { value: "6" } });
  expect(screen.getByText(/Enterprise · 199/)).toBeVisible();
  fireEvent.click(screen.getByText("Revoir l’écart initial"));
  expect(screen.queryByText(/Simulation ·/)).toBeNull();
  expect(importEntities).not.toHaveBeenCalled();
  expect(parseImportFileAction).not.toHaveBeenCalled();
});
