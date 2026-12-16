// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DocumentUpload } from "./document-upload";

function chooseFile(container: HTMLElement) {
  const input = container.querySelector('input[type="file"]') as HTMLInputElement;
  const file = new File(["%PDF-1.7"], "justificatif.pdf", { type: "application/pdf" });
  fireEvent.change(input, { target: { files: [file] } });
}

describe("DocumentUpload (A216)", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("n'affiche pas de succès si la réponse ne confirme pas l'enregistrement", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ data: { fileName: "justificatif.pdf", fileUrl: null } }), { status: 200 })
    );
    const { container } = render(<DocumentUpload endpoint="/api/portal/upload-document" />);
    chooseFile(container);
    fireEvent.click(screen.getByRole("button", { name: /Envoyer le document/ }));

    expect(await screen.findByText(/n'a pas été enregistré/)).toBeInTheDocument();
    expect(screen.queryByText("Document envoyé avec succès")).not.toBeInTheDocument();
  });

  it("affiche le message d'erreur du serveur", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ error: { message: "Le document n'a pas pu être enregistré." } }), { status: 502 })
    );
    const { container } = render(<DocumentUpload endpoint="/api/portal/upload-document" />);
    chooseFile(container);
    fireEvent.click(screen.getByRole("button", { name: /Envoyer le document/ }));

    expect(await screen.findByText("Le document n'a pas pu être enregistré.")).toBeInTheDocument();
  });

  it("affiche le succès quand l'identifiant du document est renvoyé", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ data: { document: { id: "doc-1" }, fileName: "justificatif.pdf" } }), { status: 201 })
    );
    const { container } = render(<DocumentUpload endpoint="/api/portal/upload-document" />);
    chooseFile(container);
    fireEvent.click(screen.getByRole("button", { name: /Envoyer le document/ }));

    expect(await screen.findByText("Document envoyé avec succès")).toBeInTheDocument();
  });
});
