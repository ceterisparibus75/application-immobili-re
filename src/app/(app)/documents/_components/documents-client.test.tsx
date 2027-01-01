// @vitest-environment jsdom
import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { DocumentsClient } from "./documents-client";

vi.mock("next/link", () => ({
  default: ({ href, children, className }: { href: string; children: React.ReactNode; className?: string }) =>
    React.createElement("a", { href, className }, children),
}));

vi.mock("@/actions/document", () => ({
  updateDocument: vi.fn(),
  deleteDocument: vi.fn(),
  bulkUpdateCategory: vi.fn(),
}));

const documentItem = {
  id: "doc-1",
  fileName: "Bail Marie Dupont.pdf",
  fileUrl: "/demo/bail.pdf",
  fileSize: 1000,
  mimeType: "application/pdf",
  category: "bail",
  description: "Bail signé",
  expiresAt: null,
  storagePath: null,
  aiSummary: "Bail signé",
  aiTags: ["bail"],
  aiMetadata: null,
  aiStatus: "done",
  aiAnalyzedAt: null,
  buildingId: null,
  lotId: null,
  leaseId: null,
  tenantId: null,
  createdAt: new Date("2026-01-01"),
  building: null,
  lot: null,
  lease: null,
  tenant: null,
  userTags: [],
  versionOf: null,
  versionNumber: 1,
  versions: [],
};

describe("DocumentsClient", () => {
  it("affiche un état vide quand aucun document", () => {
    render(<DocumentsClient societyId="society-1" initialDocuments={[]} datarooms={[]} />);
    expect(screen.getByText("Aucun document trouvé")).toBeInTheDocument();
  });

  it("affiche les documents et permet de chercher", () => {
    render(<DocumentsClient societyId="society-1" initialDocuments={[documentItem]} datarooms={[]} />);
    expect(screen.getByText("Bail Marie Dupont.pdf")).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText(/Rechercher dans les documents/i), { target: { value: "introuvable" } });
    expect(screen.getByText("Aucun document trouvé")).toBeInTheDocument();
  });

  it("A176 — l'aperçu et le téléchargement principaux ouvrent la dernière version", () => {
    const versioned = {
      ...documentItem,
      storagePath: "documents/society-1/bail-v1.pdf",
      versions: [
        { id: "doc-3", fileName: "Bail v3.pdf", versionNumber: 3, createdAt: new Date("2026-03-01"), fileUrl: "x", storagePath: "documents/society-1/bail-v3.pdf", mimeType: "application/pdf" },
        { id: "doc-2", fileName: "Bail v2.pdf", versionNumber: 2, createdAt: new Date("2026-02-01"), fileUrl: "x", storagePath: "documents/society-1/bail-v2.pdf", mimeType: "application/pdf" },
      ],
    };
    const { container } = render(<DocumentsClient societyId="society-1" initialDocuments={[versioned]} datarooms={[]} />);
    fireEvent.click(screen.getByText("Bail Marie Dupont.pdf"));

    const iframe = container.querySelector("iframe");
    expect(iframe?.getAttribute("src")).toBe("/api/storage/view?path=documents%2Fsociety-1%2Fbail-v3.pdf");
    const download = screen.getByRole("link", { name: /^Télécharger$/ });
    expect(download.getAttribute("href")).toBe("/api/storage/view?path=documents%2Fsociety-1%2Fbail-v3.pdf&dl=1");
    expect(download.getAttribute("download")).toBe("Bail v3.pdf");
  });
});

it("retrouve le dossier sinistre par thème et par référence sans englober les attestations", () => {
  const doc = { ...documentItem, category: "courrier_expert", userTags: ["AssureurTest"], fileName: "Expert.pdf" };
  render(<DocumentsClient societyId="society-1" initialDocuments={[doc, { ...documentItem, id: "att", category: "assurance", fileName: "Attestation.pdf" }]} datarooms={[]} />);
  for (const q of ["sinistres", "courrier de l’expert", "assureurtest"]) {
    fireEvent.change(screen.getByPlaceholderText(/Rechercher dans les documents/i), { target: { value: q } });
    expect(screen.getByText("Expert.pdf")).toBeInTheDocument();
    expect(screen.queryByText("Attestation.pdf")).not.toBeInTheDocument();
  }
});

it("isole les classements à vérifier sans modifier les documents", () => {
  const unknown = { ...documentItem, id: "other", category: "autre", fileName: "Divers.pdf" };
  render(<DocumentsClient societyId="society-1" initialDocuments={[documentItem, unknown]} datarooms={[]} />);
  fireEvent.change(screen.getByLabelText("Filtrer par type de document"), { target: { value: "review" } });
  expect(screen.getByText("Divers.pdf")).toBeInTheDocument();
  expect(screen.queryByText("Bail Marie Dupont.pdf")).not.toBeInTheDocument();
  expect(unknown.category).toBe("autre");
});

it("compare dans Versions une preuve antérieure et un original destiné au partage", () => {
  const item = { ...documentItem, versions: [{ id: "v2", versionNumber: 2, fileName: "Bail révisé.pdf", createdAt: new Date("2026-02-01"), fileUrl: "/demo/v2.pdf", storagePath: null }] };
  render(<DocumentsClient societyId="society-1" initialDocuments={[item]} datarooms={[]} />);
  fireEvent.click(screen.getByText(item.fileName));
  fireEvent.click(screen.getByText("Versions"));
  fireEvent.click(screen.getByText(/Comparer la preuve de signature/));
  const select = screen.getByLabelText(/Version visée par la preuve/);
  fireEvent.change(select, { target: { value: item.id } });
  for (const field of ["Version actuelle", "Original présenté à la signature", "Pièce prévue en dataroom"]) {
    fireEvent.change(screen.getByLabelText(field), { target: { value: "b".repeat(64) } });
  }
  expect(screen.getByText(/La preuve ne vise pas/)).toBeInTheDocument();
  fireEvent.change(select, { target: { value: "v2" } });
  expect(screen.getByText(/empreintes saisies concordent/)).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Pièce prévue en dataroom"), { target: { value: "c".repeat(64) } });
  expect(screen.getByText(/La pièce prévue en dataroom diffère/)).toBeInTheDocument();
});

it("remplace les dossiers quand la société change sur la même page", () => {
  const ui = render(<DocumentsClient societyId="society-1" initialDocuments={[documentItem]} datarooms={[]} />);
  const other = { ...documentItem, id: "doc-autre", fileName: "Bail B.pdf", storagePath: "documents/society-2/b.pdf", fileUrl: "/demo/b.pdf" };
  ui.rerender(<DocumentsClient societyId="society-2" initialDocuments={[other]} datarooms={[]} />);
  expect(screen.queryByText(documentItem.fileName)).toBeNull();
  expect(screen.getByText("Bail B.pdf")).toBeInTheDocument();
});
