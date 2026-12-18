// @vitest-environment jsdom
/**
 * Décision du 16/12/2026 (audit A390) : à l'import du grand livre, un compte
 * collectif est proposé pour chaque compte auxiliaire créé (411 locataires,
 * 401 fournisseurs), modifiable, et transmis à l'import.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({ bulkImportJournalEntries: vi.fn() }));

vi.mock("@/providers/society-provider", () => ({ useSociety: () => ({ activeSociety: { id: "s" } }) }));
vi.mock("@/actions/accounting", () => ({ bulkImportJournalEntries: actions.bulkImportJournalEntries }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import ImportGrandLivrePage from "./page";

const entries = [
  {
    journalCode: "OD",
    entryDate: "2026-01-02",
    piece: "F001",
    label: "Loyer",
    lines: [
      { accountCode: "LOC001", accountLabel: "Client locataire", debit: 850, credit: 0 },
      { accountCode: "FOU-EDF", accountLabel: "EDF", debit: 0, credit: 100 },
      { accountCode: "CAJHOLD", accountLabel: "AJ HOLD", debit: 100, credit: 0 },
      { accountCode: "706100", accountLabel: "Loyer", debit: 0, credit: 850 },
    ],
    totalDebit: 950,
    totalCredit: 950,
    isBalanced: true,
  },
];

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => ({
      ok: true,
      json: async () =>
        init?.method === "POST" || String(url).includes("import-grand-livre")
          ? { entries, source: "grand_livre", total: 1 }
          : [{ id: "a706", code: "706100", label: "Loyers" }],
    }))
  );
  actions.bulkImportJournalEntries.mockResolvedValue({
    success: true,
    data: { imported: 1, skipped: 0, errors: [], skippedDetails: [] },
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  actions.bulkImportJournalEntries.mockReset();
});

describe("Import du grand livre — compte collectif des auxiliaires", () => {
  it("propose 411000 et 401000, laisse le reste à choisir, transmet le choix modifié", async () => {
    const { container } = render(<ImportGrandLivrePage />);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(["x"], "gl.txt", { type: "text/plain" })] } });

    await screen.findByText("Comptes auxiliaires à rattacher");
    const loc = screen.getByLabelText("Compte collectif de LOC001") as HTMLSelectElement;
    const fou = screen.getByLabelText("Compte collectif de FOU-EDF") as HTMLSelectElement;
    const aj = screen.getByLabelText("Compte collectif de CAJHOLD") as HTMLSelectElement;
    expect(loc.value).toBe("411000");
    expect(fou.value).toBe("401000");
    expect(aj.value).toBe("");
    expect(screen.queryByLabelText("Compte collectif de 706100")).toBeNull();

    fireEvent.change(aj, { target: { value: "411000" } });
    fireEvent.click(screen.getByRole("button", { name: /Importer/ }));

    await waitFor(() => expect(actions.bulkImportJournalEntries).toHaveBeenCalled());
    expect(actions.bulkImportJournalEntries.mock.calls[0][2]).toMatchObject({
      createMissingAccounts: true,
      collectiveAccounts: { LOC001: "411000", "FOU-EDF": "401000", CAJHOLD: "411000" },
    });
  });
});
