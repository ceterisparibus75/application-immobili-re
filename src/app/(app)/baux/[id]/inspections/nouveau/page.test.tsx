// @vitest-environment jsdom
/**
 * Audit A62 : appliquer un modèle de pièces après avoir commencé la saisie
 * remplaçait toutes les pièces sans confirmation (observations perdues).
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmDialogProvider } from "@/components/ui/confirm-dialog";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  useParams: () => ({ id: "lease-1" }),
}));

vi.mock("@/providers/society-provider", () => ({
  useSociety: () => ({ activeSociety: { id: "society-1" } }),
}));

vi.mock("@/actions/inspection", () => ({ createInspection: vi.fn() }));

import NouvelleInspectionPage from "./page";

const NOTE = "Rayure sur le parquet";

function roomNames() {
  return screen.getAllByPlaceholderText("Ex: Salon, Chambre 1...").map((el) => (el as HTMLInputElement).value);
}

async function renderWithObservation() {
  render(
    <ConfirmDialogProvider>
      <NouvelleInspectionPage />
    </ConfirmDialogProvider>
  );
  // Le modèle n'est proposé qu'une fois le type de bail connu.
  await screen.findByRole("button", { name: "Appliquer le modèle" });
  const notes = screen.getAllByPlaceholderText("Détails, défauts constatés...");
  fireEvent.change(notes[1], { target: { value: NOTE } });
}

describe("Nouvel état des lieux — modèle de pièces (A62)", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ data: { leaseType: "HABITATION" } }), { status: 200 }))
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("demande confirmation avant de remplacer une saisie commencée, et l'annulation garde tout", async () => {
    await renderWithObservation();

    fireEvent.click(screen.getByRole("button", { name: "Remplacer par le modèle" }));
    expect(await screen.findByRole("alertdialog", { name: "Remplacer les pièces par le modèle ?" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Annuler" }));

    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(roomNames()).toEqual(["Entrée / Couloir", "Salon"]);
    expect(screen.getByDisplayValue(NOTE)).toBeInTheDocument();
  });

  it("remplace après confirmation", async () => {
    await renderWithObservation();

    fireEvent.click(screen.getByRole("button", { name: "Remplacer par le modèle" }));
    fireEvent.click(await screen.findByRole("button", { name: "Remplacer" }));

    await waitFor(() => expect(roomNames()).toContain("Cave / Parking"));
    expect(screen.queryByDisplayValue(NOTE)).not.toBeInTheDocument();
  });

  it("« Ajouter les pièces manquantes du modèle » garde la saisie et ajoute les pièces absentes", async () => {
    await renderWithObservation();

    fireEvent.click(screen.getByRole("button", { name: "Ajouter les pièces manquantes du modèle" }));

    const names = roomNames();
    expect(names.slice(0, 2)).toEqual(["Entrée / Couloir", "Salon"]);
    expect(names).toContain("Cuisine");
    expect(names.filter((n) => n === "Entrée / Couloir")).toHaveLength(1);
    expect(screen.getByDisplayValue(NOTE)).toBeInTheDocument();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("sans saisie, le modèle s'applique directement", async () => {
    render(
      <ConfirmDialogProvider>
        <NouvelleInspectionPage />
      </ConfirmDialogProvider>
    );
    fireEvent.click(await screen.findByRole("button", { name: "Appliquer le modèle" }));

    await waitFor(() => expect(roomNames()).toContain("Cuisine"));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });
});
