// @vitest-environment jsdom
/**
 * Décision du 16/12/2026 (audit A390) : écran de rattachement d'un compte
 * auxiliaire déjà importé à son compte collectif (aucun écran de modification
 * de compte n'existait).
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({ setAccountCollective: vi.fn(), initDefaultChartOfAccounts: vi.fn() }));

vi.mock("@/providers/society-provider", () => ({ useSociety: () => ({ activeSociety: { id: "s" } }) }));
vi.mock("@/actions/accounting-collective", () => ({ setAccountCollective: actions.setAccountCollective }));
vi.mock("@/actions/accounting", () => ({ initDefaultChartOfAccounts: actions.initDefaultChartOfAccounts }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import PlanComptablePage from "./page";

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      json: async () => [
        { id: "a411", code: "411000", label: "Locataires", type: "4", collectiveAccountCode: null },
        { id: "aloc", code: "LOC001", label: "Client locataire Dupont", type: "AUX", collectiveAccountCode: null },
      ],
    }))
  );
  actions.setAccountCollective.mockResolvedValue({
    success: true,
    data: { id: "aloc", code: "LOC001", type: "4", collectiveAccountCode: "411000" },
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  actions.setAccountCollective.mockReset();
});

describe("Plan comptable — compte collectif d'un auxiliaire", () => {
  it("propose 411000 pour un locataire, enregistre et affiche le rattachement", async () => {
    render(<PlanComptablePage />);
    await screen.findByText("Client locataire Dupont");
    expect(screen.getByText("Sans collectif")).toBeTruthy();
    // Seul le compte auxiliaire porte le bouton.
    expect(screen.getAllByText("Compte collectif")).toHaveLength(1);

    fireEvent.click(screen.getByText("Compte collectif"));
    const select = (await screen.findByLabelText("Compte collectif")) as HTMLSelectElement;
    expect(select.value).toBe("411000");
    fireEvent.click(screen.getByText("Enregistrer"));

    await waitFor(() => expect(actions.setAccountCollective).toHaveBeenCalledWith("s", "aloc", "411000"));
    expect(await screen.findByText("Collectif 411000")).toBeTruthy();
  });

  it("« Non rattaché » retire le collectif", async () => {
    render(<PlanComptablePage />);
    await screen.findByText("Client locataire Dupont");
    fireEvent.click(screen.getByText("Compte collectif"));
    const select = (await screen.findByLabelText("Compte collectif")) as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "" } });
    fireEvent.click(screen.getByText("Enregistrer"));

    await waitFor(() => expect(actions.setAccountCollective).toHaveBeenCalledWith("s", "aloc", null));
  });
});
