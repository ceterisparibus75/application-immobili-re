// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const sync = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ info: vi.fn(), success: vi.fn(), error: vi.fn() }));
vi.mock("@/actions/tenant-mutations", () => ({ syncTenantsToContacts: sync }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("sonner", () => ({ toast }));

import { SyncTenantsButton } from "./sync-tenants-button";

const FICHE_1 = {
  contactId: "c1",
  name: "Jean Test",
  fields: [{ field: "email", label: "courriel", current: null, next: "jean@exemple.fr" }],
};
const FICHE_2 = {
  contactId: "c2",
  name: "Marie Essai",
  fields: [{ field: "phone", label: "téléphone", current: "06 00 00 00 00", next: null }],
};

function result(overrides: Record<string, unknown>) {
  return {
    success: true,
    data: {
      created: 0, pendingCreations: 0, updated: 0, replaced: 0, kept: 0, deactivated: 0,
      pendingOverwrites: [], pendingDeactivations: [], noLongerLinked: [], changedSinceAnnouncement: false,
      ...overrides,
    },
  };
}

function renderButton() {
  render(<SyncTenantsButton societyId="s" />);
  fireEvent.click(screen.getByRole("button", { name: /Synchroniser les locataires/ }));
}

describe("« Synchroniser les locataires » — fiche par fiche (décisions D2 et D3 du 17/12/2026)", () => {
  beforeEach(() => {
    sync.mockReset();
    vi.clearAllMocks();
  });

  it("liste chaque fiche divergente avec sa case « Remplacer » (actuel puis nouveau), les créations et les retraits", async () => {
    sync.mockResolvedValueOnce(result({
      pendingCreations: 2,
      pendingOverwrites: [FICHE_1, FICHE_2],
      pendingDeactivations: [{ contactId: "z", name: "Ancien Locataire" }],
    }));
    renderButton();
    const dialog = await screen.findByRole("dialog", { name: "Synchroniser les locataires avec l'annuaire" });
    expect(dialog).toHaveTextContent("courriel : (vide) → « jean@exemple.fr »");
    expect(dialog).toHaveTextContent("téléphone : « 06 00 00 00 00 » → (vide)");
    expect(dialog).toHaveTextContent("2 fiches d'annuaire créées");
    expect(dialog).toHaveTextContent("Une fiche de locataire archivé ou fusionné retirée de l'annuaire");
    expect(dialog).toHaveTextContent("Ancien Locataire");
    expect(within(dialog).getByRole("checkbox", { name: "Remplacer les valeurs de la fiche Jean Test" })).not.toBeChecked();
    expect(within(dialog).getByRole("checkbox", { name: "Remplacer les valeurs de la fiche Marie Essai" })).not.toBeChecked();
  });

  it("annuler n'écrit rien", async () => {
    sync.mockResolvedValueOnce(result({ pendingOverwrites: [FICHE_1] }));
    renderButton();
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByRole("button", { name: "Annuler" }));
    await waitFor(() => expect(toast.info).toHaveBeenCalledWith("Synchronisation annulée : aucune fiche n'a été modifiée"));
    expect(sync).toHaveBeenCalledTimes(1);
    expect(sync).toHaveBeenCalledWith("s");
  });

  it("renvoie les valeurs annoncées des seules fiches cochées, les autres gardées, et les retraits annoncés", async () => {
    sync
      .mockResolvedValueOnce(result({ pendingOverwrites: [FICHE_1, FICHE_2], pendingDeactivations: [{ contactId: "z", name: "Ancien" }] }))
      .mockResolvedValueOnce(result({ created: 0, updated: 1, replaced: 1, kept: 1, deactivated: 1 }));
    renderButton();
    fireEvent.click(await screen.findByRole("checkbox", { name: "Remplacer les valeurs de la fiche Jean Test" }));
    fireEvent.click(screen.getByRole("button", { name: "Synchroniser et remplacer 1 fiche" }));
    await waitFor(() =>
      expect(sync).toHaveBeenLastCalledWith("s", {
        confirmation: {
          replace: [{ contactId: "c1", fields: [{ field: "email", current: null, next: "jean@exemple.fr" }] }],
          keep: ["c2"],
          deactivate: ["z"],
        },
      }),
    );
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("1 remplacée, 1 gardée telle quelle, 1 retirée de l'annuaire (locataire archivé)"),
    );
  });

  it("D3 : une fiche changée depuis l'annonce est réannoncée ; la réponse suivante garde aussi les fiches déjà gardées", async () => {
    const changed = { ...FICHE_1, fields: [{ field: "email", label: "courriel", current: "saisi@exemple.fr", next: "jean@exemple.fr" }] };
    sync
      .mockResolvedValueOnce(result({ pendingOverwrites: [FICHE_1, FICHE_2] }))
      .mockResolvedValueOnce(result({ kept: 1, changedSinceAnnouncement: true, pendingOverwrites: [changed] }))
      // Total des fiches gardées (c2, renvoyée à chaque réponse).
      .mockResolvedValueOnce(result({ updated: 1, replaced: 1, kept: 1 }));
    renderButton();
    fireEvent.click(await screen.findByRole("checkbox", { name: "Remplacer les valeurs de la fiche Jean Test" }));
    fireEvent.click(screen.getByRole("button", { name: "Synchroniser et remplacer 1 fiche" }));

    const again = await screen.findByRole("dialog", { name: "Des fiches ont changé depuis l'annonce" });
    expect(again).toHaveTextContent("courriel : « saisi@exemple.fr » → « jean@exemple.fr »");
    expect(within(again).getByRole("checkbox")).not.toBeChecked();
    fireEvent.click(within(again).getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Synchroniser et remplacer 1 fiche" }));

    await waitFor(() =>
      expect(sync).toHaveBeenLastCalledWith("s", {
        confirmation: {
          replace: [{ contactId: "c1", fields: [{ field: "email", current: "saisi@exemple.fr", next: "jean@exemple.fr" }] }],
          keep: ["c2"],
          deactivate: [],
        },
      }),
    );
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("1 remplacée, 1 gardée telle quelle"));
  });

  it("sans divergence ni retrait, aucune boîte : les créations se font directement", async () => {
    sync.mockResolvedValueOnce(result({ created: 2 }));
    renderButton();
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("2 fiches créées"));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(sync).toHaveBeenCalledTimes(1);
  });

  it("relecture R19 : fiches gardées sur deux tours comptées une seule fois ; fiche plus liée à un locataire actif signalée", async () => {
    const FICHE_3 = { ...FICHE_1, contactId: "c3", name: "Paul Exemple" };
    sync
      .mockResolvedValueOnce(result({ pendingOverwrites: [FICHE_1, FICHE_2, FICHE_3] }))
      // Tour 1 : c1 cochée mais son locataire a été fusionné ; c2 gardée ; c3 réannoncée.
      .mockResolvedValueOnce(result({ kept: 1, noLongerLinked: [{ contactId: "c1", name: "Jean Test" }], changedSinceAnnouncement: true, pendingOverwrites: [FICHE_3] }))
      // Tour 2 : c3 gardée aussi ; le serveur renvoie le total des fiches gardées (c2, c3).
      .mockResolvedValueOnce(result({ kept: 2 }));
    renderButton();
    fireEvent.click(await screen.findByRole("checkbox", { name: "Remplacer les valeurs de la fiche Jean Test" }));
    fireEvent.click(screen.getByRole("button", { name: "Synchroniser et remplacer 1 fiche" }));
    await screen.findByRole("dialog", { name: "Des fiches ont changé depuis l'annonce" });
    fireEvent.click(screen.getByRole("button", { name: "Synchroniser" }));
    await waitFor(() => expect(sync).toHaveBeenLastCalledWith("s", { confirmation: { replace: [], keep: ["c2", "c3"], deactivate: [] } }));
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        "2 gardées telles quelles, 1 fiche cochée non modifiée car plus liée à un locataire actif (fusionné ou archivé entre-temps) : Jean Test",
      ),
    );
  });
});

