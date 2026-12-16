// @vitest-environment jsdom
// A206 (audit Codex du 16/12/2026) : le lien de la recherche globale
// /documents?documentId=… ouvre le document ciblé.
import React from "react";
import { render, screen } from "@testing-library/react";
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

describe("DocumentsClient — document ciblé par la recherche globale", () => {
  it("ouvre le panneau du document transmis par documentId", () => {
    render(<DocumentsClient societyId="society-1" initialDocuments={[documentItem]} datarooms={[]} initialDocumentId="doc-1" />);
    expect(screen.getByRole("button", { name: "Aperçu" })).toBeInTheDocument();
  });

  it("n'ouvre rien sans documentId ni pour un identifiant inconnu", () => {
    const { unmount } = render(<DocumentsClient societyId="society-1" initialDocuments={[documentItem]} datarooms={[]} />);
    expect(screen.queryByRole("button", { name: "Aperçu" })).not.toBeInTheDocument();
    unmount();
    render(<DocumentsClient societyId="society-1" initialDocuments={[documentItem]} datarooms={[]} initialDocumentId="inconnu" />);
    expect(screen.queryByRole("button", { name: "Aperçu" })).not.toBeInTheDocument();
  });
});
