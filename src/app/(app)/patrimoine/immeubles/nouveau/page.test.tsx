// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const push = vi.fn();
const createBuilding = vi.fn();
const createLot = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, refresh: vi.fn() }),
}));

vi.mock("@/providers/society-provider", () => ({
  useSociety: () => ({ activeSociety: { id: "society-1" } }),
}));

vi.mock("@/actions/building", () => ({
  createBuilding: (...args: unknown[]) => createBuilding(...args),
}));

vi.mock("@/actions/lot", () => ({
  createLot: (...args: unknown[]) => createLot(...args),
}));

import NouvelImmeublePage from "./page";

function stubAnalysis(data: Record<string, unknown>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ data, duplicates: { buildings: [], lots: [] } }), { status: 200 })),
  );
}

async function importPdf() {
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  const file = new File(["%PDF-1.4"], "acte.pdf", { type: "application/pdf" });
  fireEvent.change(input, { target: { files: [file] } });
  await waitFor(() => expect(fetch).toHaveBeenCalled());
  await waitFor(() => expect(screen.getByRole("button", { name: "Créer l'immeuble" })).toBeEnabled());
}

async function submitAndConfirm() {
  fireEvent.click(screen.getByRole("button", { name: "Créer l'immeuble" }));
  fireEvent.click(await screen.findByRole("button", { name: "Enregistrer" }));
  await waitFor(() => expect(createBuilding).toHaveBeenCalled());
  return createBuilding.mock.calls[0][1] as Record<string, unknown>;
}

describe("Nouvel immeuble — préremplissage par l'IA", () => {
  beforeEach(() => {
    push.mockClear();
    createBuilding.mockReset();
    createBuilding.mockResolvedValue({ success: true, data: { id: "b1" } });
    createLot.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reprend le prix d'acquisition lu dans l'acte, l'affiche et l'envoie", async () => {
    stubAnalysis({
      name: "Immeuble Le Châtelet",
      addressLine1: "12 rue de la Paix",
      city: "Paris",
      postalCode: "75002",
      buildingType: "BUREAU",
      yearBuilt: 1975,
      totalArea: 812.5,
      acquisitionPrice: 1250000,
      acquisitionDate: "2021-06-30",
      lots: [],
    });
    render(<NouvelImmeublePage />);
    await importPdf();

    const price = screen.getByLabelText("Prix d'acquisition (€)") as HTMLInputElement;
    await waitFor(() => expect(price.value).toBe("1250000"));

    const input = await submitAndConfirm();
    expect(input.acquisitionPrice).toBe(1250000);
    expect(input.marketValue).toBe(1250000);
    expect(input.netBookValue).toBe(1250000);
    expect(input.totalArea).toBe(812.5);
    expect(input.yearBuilt).toBe(1975);
    expect(input.acquisitionDate).toBe("2021-06-30");
    expect(input.buildingType).toBe("BUREAU");
  });

  it("convertit les montants rendus en texte (espaces, virgule, symbole €) et écarte les valeurs illisibles", async () => {
    stubAnalysis({
      name: "Immeuble Le Châtelet",
      addressLine1: "12 rue de la Paix",
      city: "Paris",
      postalCode: "75002",
      buildingType: "COMMERCE",
      yearBuilt: "vers 1900",
      totalArea: "1 250,50",
      acquisitionPrice: "350 000,00 €",
      acquisitionDate: "30/06/2021",
      lots: [],
    });
    render(<NouvelImmeublePage />);
    await importPdf();

    const price = screen.getByLabelText("Prix d'acquisition (€)") as HTMLInputElement;
    await waitFor(() => expect(price.value).toBe("350000"));

    const input = await submitAndConfirm();
    expect(input.acquisitionPrice).toBe(350000);
    expect(input.totalArea).toBe(1250.5);
    expect(input.yearBuilt).toBeUndefined();
    expect(input.acquisitionDate).toBe("2021-06-30");
  });
});
