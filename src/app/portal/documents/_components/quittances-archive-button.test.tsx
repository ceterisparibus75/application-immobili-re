// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QuittancesArchiveButton } from "./quittances-archive-button";

describe("QuittancesArchiveButton (A28)", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    URL.createObjectURL = vi.fn(() => "blob:archive");
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("relaie l'avertissement des quittances manquantes après le téléchargement", async () => {
    fetchMock.mockResolvedValue(
      new Response(new Blob([new Uint8Array([1])]), {
        status: 200,
        headers: {
          "Content-Disposition": 'attachment; filename="quittances-2026-12-17.zip"',
          "X-Quittances-Manquantes": "1",
          "X-Quittances-Hors-Archive": "0",
        },
      })
    );
    render(<QuittancesArchiveButton count={61} years={[2026, 2025]} />);

    fireEvent.click(screen.getByRole("button", { name: /Télécharger tout/ }));

    expect(await screen.findByRole("status")).toHaveTextContent(
      "1 quittance n'a pas pu être récupérée : elle est indiquée dans le fichier LISEZMOI.txt de l'archive."
    );
    expect(fetchMock).toHaveBeenCalledWith("/api/portal/quittances/archive", expect.anything());
  });

  it("affiche l'erreur explicite du serveur quand rien n'a pu être récupéré", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ error: "Aucune quittance n'a pu être récupérée pour le moment." }), {
        status: 502,
        headers: { "Content-Type": "application/json" },
      })
    );
    render(<QuittancesArchiveButton count={3} years={[2026]} />);

    fireEvent.click(screen.getByRole("button", { name: /Télécharger tout/ }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Aucune quittance n'a pu être récupérée");
    expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled();
  });

  it("annonce la limite et propose le téléchargement par année", async () => {
    fetchMock.mockResolvedValue(new Response(new Blob([new Uint8Array([1])]), { status: 200 }));
    render(<QuittancesArchiveButton count={300} years={[2026, 2025, 2024]} />);

    expect(screen.getByText("Les 240 plus récentes ; téléchargez par année pour le reste.")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Année des quittances à télécharger"), { target: { value: "2025" } });
    fireEvent.click(screen.getByRole("button", { name: "Télécharger 2025" }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith("/api/portal/quittances/archive?annee=2025", expect.anything())
    );
  });
});
