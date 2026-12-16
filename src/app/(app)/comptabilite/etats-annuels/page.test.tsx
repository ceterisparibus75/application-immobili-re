// @vitest-environment jsdom
/**
 * Audit du 16/12/2026, A391 : après l'échec du chargement d'un autre exercice,
 * le bilan précédent restait affiché et le bouton exportait bilan-gestion-2026.csv
 * alors que le sélecteur indiquait 2025.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AnnualStatements } from "@/actions/annual-statements";

const actions = vi.hoisted(() => ({
  getAnnualStatements: vi.fn(),
  getFiscalYears: vi.fn(),
}));

vi.mock("@/providers/society-provider", () => ({ useSociety: () => ({ activeSociety: { id: "s" } }) }));
vi.mock("@/actions/annual-statements", () => ({ getAnnualStatements: actions.getAnnualStatements }));
vi.mock("@/actions/accounting", () => ({ getFiscalYears: actions.getFiscalYears }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import AnnualStatementsPage from "./page";

function statements(id: string, year: number, products: number): AnnualStatements {
  return {
    fiscalYear: { id, year, startDate: new Date(`${year}-01-01`), endDate: new Date(`${year}-12-31`) },
    balanceSheet: {
      assets: [{ accountId: "b", code: "512000", label: "Banque", amount: products, gross: products, depreciation: 0 }],
      liabilities: [{ accountId: "result", code: "120000", label: "Résultat de l'exercice", amount: products }],
      totalGrossAssets: products,
      totalDepreciation: 0,
      totalAssets: products,
      totalLiabilities: products,
      result: products,
      balanced: true,
      gap: 0,
      unclassified: [],
      abnormalContraAccounts: [],
      openingCheck: { status: "NON_CONTROLE", previousYear: null, discrepancies: [] },
    },
    incomeStatement: {
      charges: [],
      products: [{ accountId: `p${year}`, code: `70610${year % 10}`, label: `Loyers ${year}`, amount: products }],
      totalCharges: 0,
      totalProducts: products,
      result: products,
    },
  };
}

const downloads: string[] = [];

beforeEach(() => {
  downloads.length = 0;
  actions.getFiscalYears.mockResolvedValue({
    success: true,
    data: [
      { id: "y26", year: 2026, isClosed: false },
      { id: "y25", year: 2025, isClosed: true },
    ],
  });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    downloads.push(this.download);
  });
  vi.stubGlobal("URL", Object.assign(class extends URL {}, { createObjectURL: () => "blob:local", revokeObjectURL: () => {} }));
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  actions.getAnnualStatements.mockReset();
});

const exportButton = () => screen.getByText("Export CSV").closest("button") as HTMLButtonElement;

describe("Bilan de gestion — export lié à l'exercice affiché (A391)", () => {
  it("échec du chargement de 2025 : le bilan 2026 n'est plus affiché ni exportable", async () => {
    actions.getAnnualStatements.mockImplementation(async (_s: string, id: string) =>
      id === "y26" ? { success: true, data: statements("y26", 2026, 4200) } : { success: false, error: "Exercice introuvable" }
    );
    render(<AnnualStatementsPage />);
    await screen.findByText("Loyers 2026");
    await waitFor(() => expect(exportButton().disabled).toBe(false));

    const select = screen.getByRole("combobox") as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "y25" } });
    await waitFor(() => expect(actions.getAnnualStatements).toHaveBeenCalledWith("s", "y25"));
    await waitFor(() => expect((screen.getByText("Actualiser").closest("button") as HTMLButtonElement).disabled).toBe(false));

    expect(select.value).toBe("y25");
    expect(screen.queryByText("Loyers 2026")).toBeNull();
    expect(exportButton().disabled).toBe(true);
    fireEvent.click(exportButton());
    expect(downloads).toEqual([]);
  });

  it("réponse tardive d'un exercice quitté ignorée : l'export suit l'exercice sélectionné", async () => {
    let resolve2025: (value: unknown) => void = () => {};
    actions.getAnnualStatements.mockImplementation((_s: string, id: string) =>
      id === "y26"
        ? Promise.resolve({ success: true, data: statements("y26", 2026, 4200) })
        : new Promise((resolve) => {
            resolve2025 = resolve;
          })
    );
    render(<AnnualStatementsPage />);
    await screen.findByText("Loyers 2026");

    const select = screen.getByRole("combobox") as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "y25" } });
    await waitFor(() => expect(actions.getAnnualStatements).toHaveBeenCalledWith("s", "y25"));
    fireEvent.change(select, { target: { value: "y26" } });
    await screen.findByText("Loyers 2026");

    await act(async () => {
      resolve2025({ success: true, data: statements("y25", 2025, 3100) });
    });

    expect(select.value).toBe("y26");
    expect(screen.queryByText("Loyers 2025")).toBeNull();
    await waitFor(() => expect(exportButton().disabled).toBe(false));
    fireEvent.click(exportButton());
    expect(downloads).toEqual(["bilan-gestion-2026.csv"]);
  });

  it("A389 : l'actif affiche brut, amortissements et net", async () => {
    const data = statements("y26", 2026, 15000);
    data.balanceSheet.assets = [
      { accountId: "i", code: "213100", label: "Immeuble", amount: 90000, gross: 100000, depreciation: 10000, depreciationAccounts: ["281310"] },
    ];
    actions.getAnnualStatements.mockResolvedValue({ success: true, data });
    render(<AnnualStatementsPage />);

    await screen.findByText("Immeuble");
    expect(screen.getByText("Amort. et dépréc.")).toBeTruthy();
    expect(screen.getByText("Déduit : 281310")).toBeTruthy();
  });
});
