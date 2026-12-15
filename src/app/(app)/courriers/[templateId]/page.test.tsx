// @vitest-environment jsdom
/**
 * Audit Codex du 16/12/2026, A187 : en changeant de destinataire (ou en passant en mode collectif),
 * le formulaire gardait les valeurs du précédent — B recevait l'adresse de A.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ADDRESS_A = "12 rue des Lilas, 75011 Paris";

const actions = vi.hoisted(() => ({
  generateLetter: vi.fn(),
  getAutoFillData: vi.fn(),
  getTenantsWithLease: vi.fn(),
  getBuildingsWithTenants: vi.fn(),
  getOwnerTenantsWithLease: vi.fn(),
  sendLetterByEmail: vi.fn(),
  sendLetterToBuilding: vi.fn(),
  sendLetterToOwnerTenants: vi.fn(),
}));

vi.mock("next/navigation", () => ({ useParams: () => ({ templateId: "quittance_loyer" }) }));
vi.mock("@/providers/society-provider", () => ({ useSociety: () => ({ activeSociety: { id: "society-1" } }) }));
vi.mock("@/actions/letter-template", () => ({
  generateLetter: actions.generateLetter,
  getAutoFillData: actions.getAutoFillData,
  getTenantsWithLease: actions.getTenantsWithLease,
  getBuildingsWithTenants: actions.getBuildingsWithTenants,
  getOwnerTenantsWithLease: actions.getOwnerTenantsWithLease,
}));
vi.mock("@/actions/letter-template-email", () => ({
  sendLetterByEmail: actions.sendLetterByEmail,
  sendLetterToBuilding: actions.sendLetterToBuilding,
  sendLetterToOwnerTenants: actions.sendLetterToOwnerTenants,
}));

import GenerateLetterPage from "./page";

const society = { societyName: "SCI Les Tilleuls", societyAddress: "1 rue de la Paix\n75002 Paris", societySiret: "" };
const dataA = {
  ...society,
  tenantName: "Alice Martin",
  tenantAddress: ADDRESS_A,
  lotAddress: "3 place du Marché, 69001 Lyon",
  leaseStart: "01/01/2024",
  leaseEnd: "",
  rentAmount: "900,00 €",
  chargesAmount: "50,00 €",
  destinationBien: "logement",
};
// Bruno : fiche incomplète (ni adresse, ni loyer connus).
const dataB = { ...society, tenantName: "Bruno Petit", tenantAddress: "", lotAddress: "8 allée des Pins, 69003 Lyon" };

beforeEach(() => {
  vi.clearAllMocks();
  actions.getTenantsWithLease.mockResolvedValue({
    success: true,
    data: [
      { id: "tenant-a", name: "Alice Martin", leaseId: "lease-a" },
      { id: "tenant-b", name: "Bruno Petit", leaseId: "lease-b" },
    ],
  });
  actions.getBuildingsWithTenants.mockResolvedValue({ success: true, data: [] });
  actions.getOwnerTenantsWithLease.mockResolvedValue({
    success: true,
    data: [{ id: "tenant-a", name: "Alice Martin", leaseId: "lease-a", societyId: "society-1", societyName: "SCI Les Tilleuls" }],
  });
  actions.getAutoFillData.mockImplementation(async (_societyId: string, tenantId?: string) => ({
    success: true,
    data: tenantId === "tenant-a" ? dataA : tenantId === "tenant-b" ? dataB : society,
  }));
  actions.sendLetterToOwnerTenants.mockResolvedValue({
    success: true,
    data: { sent: 1, archived: 1, errors: [], warnings: [] },
  });
});

async function selectTenant(id: string, expectedName: string) {
  fireEvent.change(screen.getByRole("combobox"), { target: { value: id } });
  await screen.findByDisplayValue(expectedName);
}

describe("Courriers — changement de destinataire (A187)", () => {
  it("B, dont la fiche n'a pas d'adresse, ne garde ni l'adresse ni le loyer de A", async () => {
    render(<GenerateLetterPage />);
    await waitFor(() => expect(screen.getAllByRole("option").length).toBeGreaterThan(1));

    await selectTenant("tenant-a", "Alice Martin");
    expect(screen.getByDisplayValue(ADDRESS_A)).toBeInTheDocument();
    expect(screen.getByDisplayValue("900,00 €")).toBeInTheDocument();

    await selectTenant("tenant-b", "Bruno Petit");
    expect(screen.queryByDisplayValue(ADDRESS_A)).not.toBeInTheDocument();
    expect(screen.queryByDisplayValue("900,00 €")).not.toBeInTheDocument();
    expect(screen.queryByDisplayValue("Alice Martin")).not.toBeInTheDocument();
    // Le champ manquant est signalé.
    expect(screen.getByRole("alert")).toHaveTextContent(/Adresse du locataire/);
  });

  it("en mode propriétaire, aucune donnée du destinataire précédent n'est transmise", async () => {
    render(<GenerateLetterPage />);
    await waitFor(() => expect(screen.getAllByRole("option").length).toBeGreaterThan(1));
    await selectTenant("tenant-a", "Alice Martin");

    fireEvent.click(screen.getByRole("button", { name: /Tout le propriétaire/ }));
    fireEvent.click(await screen.findByRole("button", { name: /Envoyer à tous les locataires/ }));

    await waitFor(() => expect(actions.sendLetterToOwnerTenants).toHaveBeenCalled());
    const input = actions.sendLetterToOwnerTenants.mock.calls[0][1] as {
      commonValues: Record<string, string>;
      leaseIds?: string[];
    };
    expect(Object.values(input.commonValues)).not.toContain(ADDRESS_A);
    expect(Object.values(input.commonValues)).not.toContain("Alice Martin");
    expect(Object.values(input.commonValues)).not.toContain("900,00 €");
    expect(input.leaseIds).toEqual(["lease-a"]);
  });
});
