// @vitest-environment jsdom
import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { restoreTenant, push, toastWarning } = vi.hoisted(() => ({ restoreTenant: vi.fn(), push: vi.fn(), toastWarning: vi.fn() }));
vi.mock("@/actions/tenant-restore", () => ({ restoreTenant }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, refresh: vi.fn() }) }));
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => React.createElement("a", { href }, children),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), warning: toastWarning } }));

import { ArchivedTenantView, type ArchivedTenantSummary } from "./archived-tenant-view";

const base: ArchivedTenantSummary = {
  id: "tenant-1",
  entityType: "PERSONNE_PHYSIQUE",
  companyName: null,
  firstName: "Camille",
  lastName: "Test",
  displayName: null,
  email: "camille@example.invalid",
  deletedAt: new Date("2026-12-10T10:00:00Z"),
  archivedReason: "Suppression utilisateur",
  anonymized: false,
};

describe("ArchivedTenantView", () => {
  beforeEach(() => {
    restoreTenant.mockReset();
    push.mockReset();
  });

  it("propose la restauration après confirmation et ouvre la fiche restaurée", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    restoreTenant.mockResolvedValue({ success: true, data: { tenantId: "tenant-1" } });
    render(<ArchivedTenantView societyId="society-1" tenant={base} canEdit />);

    expect(screen.getByRole("heading", { name: "Camille Test" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("archivé le 10/12/2026");
    fireEvent.click(screen.getByRole("button", { name: /Restaurer le locataire/ }));

    await waitFor(() => expect(restoreTenant).toHaveBeenCalledWith("society-1", "tenant-1"));
    expect(confirmSpy).toHaveBeenCalledWith(expect.stringContaining("Restaurer ce locataire ?"));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/locataires/tenant-1"));
    confirmSpy.mockRestore();
  });

  it("relecture adverse — rôle LECTURE (canEdit faux) : aucun bouton de restauration", () => {
    render(<ArchivedTenantView societyId="society-1" tenant={base} canEdit={false} />);
    expect(screen.getByRole("status")).toHaveTextContent("archivé le 10/12/2026");
    expect(screen.queryByRole("button", { name: /Restaurer le locataire/ })).toBeNull();
    expect(screen.getByText(/Seul un gestionnaire de la société peut le restaurer/)).toBeInTheDocument();
  });

  it("relecture adverse — un locataire actif a déjà ce courriel : avertissement affiché après la restauration", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    toastWarning.mockReset();
    restoreTenant.mockResolvedValue({
      success: true,
      data: { tenantId: "tenant-1", warning: "Un locataire actif a déjà ce courriel : vérifiez qu'il ne s'agit pas d'un doublon." },
    });
    render(<ArchivedTenantView societyId="society-1" tenant={base} canEdit />);
    fireEvent.click(screen.getByRole("button", { name: /Restaurer le locataire/ }));

    await waitFor(() => expect(toastWarning).toHaveBeenCalledWith(expect.stringMatching(/Un locataire actif a déjà ce courriel/)));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/locataires/tenant-1"));
    confirmSpy.mockRestore();
  });

  it("n'appelle pas l'action si la confirmation est refusée", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<ArchivedTenantView societyId="society-1" tenant={base} canEdit />);
    fireEvent.click(screen.getByRole("button", { name: /Restaurer le locataire/ }));
    await waitFor(() => expect(confirmSpy).toHaveBeenCalled());
    expect(restoreTenant).not.toHaveBeenCalled();
    confirmSpy.mockRestore();
  });

  it("affiche le refus renvoyé par le serveur", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    restoreTenant.mockResolvedValue({ success: false, error: "Une demande d'effacement RGPD vise ce locataire" });
    render(<ArchivedTenantView societyId="society-1" tenant={base} canEdit />);
    fireEvent.click(screen.getByRole("button", { name: /Restaurer le locataire/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("demande d'effacement RGPD");
    expect(push).not.toHaveBeenCalled();
    confirmSpy.mockRestore();
  });

  it("locataire anonymisé : nom masqué, aucun bouton de restauration", () => {
    render(<ArchivedTenantView societyId="society-1" tenant={{ ...base, firstName: null, lastName: null, anonymized: true }} canEdit />);
    expect(screen.getByRole("heading", { name: "Locataire anonymisé" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Restaurer/ })).toBeNull();
    expect(screen.getByText(/ne peut pas être restauré/)).toBeInTheDocument();
  });
});
