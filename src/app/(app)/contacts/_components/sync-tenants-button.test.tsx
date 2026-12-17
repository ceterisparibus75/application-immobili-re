// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmDialogProvider } from "@/components/ui/confirm-dialog";

const sync = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ info: vi.fn(), success: vi.fn(), error: vi.fn() }));
vi.mock("@/actions/tenant-mutations", () => ({ syncTenantsToContacts: sync }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("sonner", () => ({ toast }));

import { SyncTenantsButton } from "./sync-tenants-button";

const PENDING = [
  {
    contactId: "c1",
    name: "Jean Test",
    fields: [{ field: "email", label: "courriel", current: null, next: "jean@exemple.fr" }],
  },
];

function renderButton() {
  render(
    <ConfirmDialogProvider>
      <SyncTenantsButton societyId="s" />
    </ConfirmDialogProvider>
  );
  fireEvent.click(screen.getByRole("button", { name: /Synchroniser les locataires/ }));
}

describe("« Synchroniser les locataires » — remplacements et retraits annoncés (audit A590, revue R17)", () => {
  beforeEach(() => {
    sync.mockReset();
    vi.clearAllMocks();
  });

  it("annonce le courriel qui serait rétabli et n'écrit rien si l'utilisateur annule", async () => {
    sync.mockResolvedValueOnce({ success: true, data: { created: 0, updated: 0, deactivated: 0, pendingOverwrites: PENDING, pendingDeactivations: 0 } });
    renderButton();
    const dialog = await screen.findByRole("alertdialog", { name: "Remplacer les valeurs d'une fiche d'annuaire ?" });
    expect(dialog).toHaveTextContent("Jean Test");
    expect(dialog).toHaveTextContent("courriel (vide) → « jean@exemple.fr »");
    fireEvent.click(screen.getByRole("button", { name: "Annuler" }));
    await waitFor(() => expect(toast.info).toHaveBeenCalledWith("Synchronisation annulée : aucune fiche n'a été modifiée"));
    expect(sync).toHaveBeenCalledTimes(1);
    expect(sync).toHaveBeenCalledWith("s");
  });

  it("relance avec confirmation explicite après « Remplacer et synchroniser »", async () => {
    sync
      .mockResolvedValueOnce({ success: true, data: { created: 0, updated: 0, deactivated: 0, pendingOverwrites: PENDING, pendingDeactivations: 0 } })
      .mockResolvedValueOnce({ success: true, data: { created: 0, updated: 1, deactivated: 1, pendingOverwrites: [], pendingDeactivations: 0 } });
    renderButton();
    fireEvent.click(await screen.findByRole("button", { name: "Remplacer et synchroniser" }));
    await waitFor(() => expect(sync).toHaveBeenLastCalledWith("s", { confirmOverwrites: true }));
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("0 contacts créés, 1 mis à jour, 1 retiré de l'annuaire (locataire archivé)")
    );
  });

  it("annonce le nombre de fiches retirées de l'annuaire avant de les retirer (revue R17, M6)", async () => {
    sync
      .mockResolvedValueOnce({ success: true, data: { created: 0, updated: 0, deactivated: 0, pendingOverwrites: [], pendingDeactivations: 3 } })
      .mockResolvedValueOnce({ success: true, data: { created: 0, updated: 0, deactivated: 3, pendingOverwrites: [], pendingDeactivations: 0 } });
    renderButton();
    const dialog = await screen.findByRole("alertdialog", { name: "Retirer de l'annuaire les fiches de locataires archivés ?" });
    expect(dialog).toHaveTextContent("3 fiches de locataires archivés ou fusionnés seront retirées de l'annuaire");
    fireEvent.click(screen.getByRole("button", { name: "Synchroniser" }));
    await waitFor(() => expect(sync).toHaveBeenLastCalledWith("s", { confirmOverwrites: true }));
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("0 contacts créés, 3 retirés de l'annuaire (locataires archivés)")
    );
  });

  it("sans remplacement, aucune boîte de confirmation", async () => {
    sync.mockResolvedValueOnce({ success: true, data: { created: 2, updated: 0, deactivated: 0, pendingOverwrites: [], pendingDeactivations: 0 } });
    renderButton();
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("2 contacts créés"));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(sync).toHaveBeenCalledTimes(1);
  });
});
