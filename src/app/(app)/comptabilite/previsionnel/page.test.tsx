// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { defaults } from "@/lib/treasury/model";
import { treasuryDashboard, saveTreasuryPlan, decideTreasuryArbitrage } from "@/actions/treasury";
import TreasuryPage from "./page";

vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-society-id": "a" }) }));
vi.mock("@/lib/active-society", () => ({ requirePageSocietyAccess: async (id: string) => id }));
vi.mock("@/actions/treasury", () => ({
  treasuryDashboard: vi.fn(),
  saveTreasuryPlan: vi.fn(),
  decideTreasuryArbitrage: vi.fn(),
}));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
it("n’affiche aucun compte en cas de refus serveur", async () => {
  vi.mocked(treasuryDashboard).mockResolvedValue(null);
  render(await TreasuryPage());
  expect(screen.getByRole("alert").textContent).toContain("insuffisants");
  expect(screen.queryByLabelText("Compte")).toBeNull();
});
it("limite le lecteur à la simulation locale et préserve le solde inconnu", async () => {
  vi.mocked(treasuryDashboard).mockResolvedValue({
    today: "2026-03-01",
    deals: [],
    entities: [
      {
        id: "a",
        name: "Fictive A",
        edit: false,
        checkedAt: "2026-03-01T07:45:00Z",
        accounts: [],
        rows: [],
        buildings: [],
        debt: 0,
        advances: 0,
        plan: defaults,
        version: 0,
        warnings: [],
      },
    ],
  });
  render(await TreasuryPage());
  expect(treasuryDashboard).toHaveBeenCalledWith("a");
  expect(screen.getByText(/Dernier contrôle automatique/).textContent).toContain("08:45");
  expect(screen.getByRole("link", { name: /Régler les alertes/ }).getAttribute("href")).toBe(
    "/notifications/preferences",
  );
  expect(screen.getAllByText("Inconnu").length).toBeGreaterThan(0);
  fireEvent.change(screen.getByLabelText("Société"), { target: { value: "a" } });
  fireEvent.change(screen.getByLabelText("Horizon"), { target: { value: "m" } });
  fireEvent.change(screen.getByLabelText("Scénario"), { target: { value: "s" } });
  expect(screen.getAllByRole("table")[0].querySelectorAll("tbody tr")).toHaveLength(12);
  fireEvent.click(screen.getByText(/Hypothèses, réserve/));
  expect(screen.getByText(/lecture seule/)).toBeTruthy();
  expect(screen.queryByText("Enregistrer les hypothèses")).toBeNull();
  expect(saveTreasuryPlan).not.toHaveBeenCalled();
});

it.each([true, false])("présente les commandes selon le double mandat (%s)", async (manage) => {
  const entities = ["a", "b"].map((id) => ({
    id,
    name: "Fictive " + id,
    edit: false,
    accounts: [
      { id, bank: "Test", name: id, booked: 1000, warning: false, gap: 0, sync: null, imported: null },
    ],
    rows: [],
    buildings: [],
    debt: 0,
    advances: 0,
    plan: defaults,
    version: 0,
    warnings: [],
  }));
  vi.mocked(treasuryDashboard).mockResolvedValue({
    today: "2026-03-01",
    entities: entities.map((e) => ({ ...e, accounts: e.accounts.map((a) => ({ ...a, booked: null })) })),
    deals: [
      {
        id: "test",
        sourceId: "b",
        targetId: "a",
        manage,
        state: "PROPOSED",
        scenario: "base",
        due: "2026-03-05",
        convention: "Convention fictive",
        amount: 1000,
        debit: null,
        credit: null,
        sourceAccount: null,
        targetAccount: null,
        decidedAt: undefined,
        checkedAt: undefined,
        completedAt: undefined,
      },
    ],
  });
  render(await TreasuryPage());
  if (!manage) {
    expect(screen.queryByText("Valider le suivi")).toBeNull();
    return;
  }
  vi.mocked(decideTreasuryArbitrage).mockResolvedValue({ error: "Simulation refusée" });
  fireEvent.click(screen.getByText("Examiner la proposition enregistrée"));
  fireEvent.click(screen.getByText("Valider le suivi"));
  expect(await screen.findByText("Simulation refusée")).toBeTruthy();
  expect(decideTreasuryArbitrage).toHaveBeenCalledWith(
    expect.objectContaining({ id: "test", sourceAccount: "b", targetAccount: "a", action: "APPROVE" }),
  );
});

it("rend visible une tension locale malgré l’excédent du groupe et recalcule le net par compte", async () => {
  const entities = ["A", "B"].map((id) => ({
    id,
    name: "Société " + id,
    edit: false,
    debt: 0,
    advances: 0,
    buildings: [],
    version: 0,
    warnings: [],
    accounts: [
      {
        id,
        bank: "Banque " + id,
        name: "Courant",
        booked: id === "A" ? null : 100000,
        reported: id === "A" ? 98000 : 100000,
        gap: id === "A" ? -2000 : 0,
        warning: false,
        historyComplete: true,
        sync: null,
        imported: null,
      },
    ],
    rows:
      id === "A"
        ? [
            {
              id: "due",
              kind: "charge" as const,
              day: "2026-03-01",
              label: "Échéance",
              amount: -2000,
              open: -2000,
            },
          ]
        : [],
    plan: {
      ...defaults,
      accounts: [{ id, blocked: 0, fixed: id === "A" ? 40000 : 0, netOfHolds: id === "A", default: true }],
      events:
        id === "A"
          ? [
              {
                id: "op",
                kind: "charge" as const,
                day: "2026-03-01",
                account: id,
                label: "Débit",
                amount: -2000,
                reserved: true,
                covers: "due",
                match: "ref",
                building: "",
                proof: "",
                fees: 0,
                pair: "",
              },
            ]
          : [],
    },
  }));
  vi.mocked(treasuryDashboard).mockResolvedValue({ today: "2026-03-01", deals: [], entities });
  render(await TreasuryPage());
  const balance = () => screen.getByText("Disponible initial").parentElement?.textContent?.replace(/\s/g, "");
  expect(balance()).toContain("1980,00");
  fireEvent.click(screen.getByText("Voir Société A"));
  expect(balance()).toContain("980,00");
  fireEvent.click(screen.getByText(/Hypothèses, réserve/));
  const basis = screen.getByLabelText(/Base du solde transmis/);
  fireEvent.change(basis, { target: { value: "booked" } });
  expect(balance()).toContain("Inconnu");
  fireEvent.change(basis, { target: { value: "net" } });
  expect(balance()).toContain("980,00");
  expect(screen.getByText("Fin de période").parentElement?.textContent).toContain("980,00");
  fireEvent.change(screen.getByLabelText(/Échéance déjà prévue/), { target: { value: "" } });
  expect(screen.getByText("Fin de période").parentElement?.textContent).toContain("960,00");
});
