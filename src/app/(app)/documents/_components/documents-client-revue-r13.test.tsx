// @vitest-environment jsdom
// Revue R13 (16/12/2026) des corrections A545 à A550 : scénarios du relecteur
// inversés, plus les variantes (formulaire modifié, fiche quittée, version affichée).
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DocumentsClient } from "./documents-client";
import { bulkUpdateCategory, deleteDocument, reloadDocuments, updateDocument } from "@/actions/document";

vi.mock("next/link", () => ({
  default: ({ href, children, className }: { href: string; children: React.ReactNode; className?: string }) =>
    React.createElement("a", { href, className }, children),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn() }));
vi.mock("@/lib/document-ai-reading", () => ({ runDocumentAiReading: vi.fn(), DOCUMENT_AI_READING_FAILED: "x" }));
vi.mock("@/actions/document", () => ({
  reloadDocuments: vi.fn(),
  updateDocument: vi.fn(),
  deleteDocument: vi.fn(),
  bulkUpdateCategory: vi.fn(),
}));
const confirmMock = vi.fn(async (_options: unknown) => true);
vi.mock("@/components/ui/confirm-dialog", () => ({ useConfirm: () => confirmMock }));

const base = {
  id: "doc-1",
  fileName: "Bail.pdf",
  fileUrl: "/demo/bail.pdf",
  fileSize: 1000,
  mimeType: "application/pdf",
  category: "bail",
  description: "Bail signé",
  expiresAt: null as Date | null,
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
  userTags: [] as string[],
  versionOf: null,
  versionNumber: 1,
  versions: [] as Array<Record<string, unknown>>,
};
const a = { ...base, id: "a", fileName: "Alpha.pdf", description: "Premier", expiresAt: new Date("2027-03-01"), userTags: ["alpha"], aiSummary: "Ancienne clause", createdAt: new Date("2026-01-02") };
const b = { ...base, id: "b", fileName: "Beta.pdf", category: "autre", description: "Second", aiSummary: "Clause Beta" };
const v2 = { id: "v2", versionNumber: 2, fileName: "Nouveau.pdf", fileUrl: "/v2.pdf", storagePath: null, mimeType: "application/pdf", createdAt: new Date("2026-02-01") };

type Item = typeof base;
const open = (items: Item[] = [a, b], extra: Record<string, unknown> = {}) =>
  render(<DocumentsClient societyId="soc" initialDocuments={items as never} datarooms={[]} initialDocumentId="a" {...extra} />);
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const click = async (el: Element) => { await act(async () => { fireEvent.click(el); }); };
const deferred = <T,>() => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
};
/** Ligne de la liste (pas le titre du panneau). */
const row = (name: string) => screen.getAllByText(name).map((el) => el.closest("tr")).find(Boolean)!;

const net = vi.fn();
beforeEach(() => {
  net.mockReset();
  vi.stubGlobal("fetch", net);
  net.mockResolvedValue({ ok: false, status: 404, json: async () => ({}) });
  confirmMock.mockReset();
  confirmMock.mockResolvedValue(true);
  vi.mocked(reloadDocuments).mockReset();
  vi.mocked(updateDocument).mockReset();
  vi.mocked(deleteDocument).mockReset();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });


const uploadVersion = async (container: HTMLElement) => {
  net.mockResolvedValueOnce({ ok: true, json: async () => ({ success: true, version: { id: "v2", versionNumber: 2 } }) });
  await act(async () => {
    fireEvent.change(container.querySelector("input[type=file]")!, { target: { files: [new File(["x"], "N.pdf", { type: "application/pdf" })] } });
  });
};
const description = () => screen.getByPlaceholderText(/Description optionnelle/) as HTMLTextAreaElement;

describe("Revue R13 — formulaire Éditer conservé entre onglets", () => {
  it("formulaire non modifié : la catégorie changée ailleurs puis relue est reprise, jamais écrasée", async () => {
    vi.mocked(updateDocument).mockResolvedValue({ success: true });
    vi.mocked(reloadDocuments).mockResolvedValue({ success: true, data: [{ ...a, category: "facture" }, b] } as never);
    const { container } = open();
    await click(button("Éditer"));
    await click(button("Versions"));
    await uploadVersion(container);
    expect(reloadDocuments).toHaveBeenCalled();
    await click(button("Éditer"));
    fireEvent.change(description(), { target: { value: "Nouvelle description" } });
    expect(screen.queryByText(/modifié pendant votre saisie/)).toBeNull();
    await click(button("Enregistrer"));
    // Catégorie non touchée : non envoyée (mise à jour partielle, revue R15), donc jamais « bail ».
    expect(vi.mocked(updateDocument).mock.calls[0][2]).toEqual({ description: "Nouvelle description", expected: { description: "Premier" } });
  });

  it("formulaire modifié puis document changé en dessous : avertissement, seuls les champs saisis sont envoyés", async () => {
    vi.mocked(updateDocument).mockResolvedValue({ success: true });
    vi.mocked(bulkUpdateCategory).mockResolvedValue({ success: true, data: { updated: 1 } } as never);
    vi.mocked(reloadDocuments).mockResolvedValue({ success: true, data: [{ ...a, category: "facture", userTags: ["alpha", "urgent"] }, b] } as never);
    const { container } = open();
    await click(button("Éditer"));
    fireEvent.change(description(), { target: { value: "Ma saisie" } });
    await click(button("Versions"));
    await uploadVersion(container);
    await click(button("Éditer"));
    expect(description().value).toBe("Ma saisie");
    expect(screen.getByText(/modifié pendant votre saisie/)).toBeTruthy();
    await click(button("Enregistrer"));
    expect(vi.mocked(updateDocument).mock.calls[0][1]).toBe("a");
    expect(vi.mocked(updateDocument).mock.calls[0][2]).toEqual({ description: "Ma saisie", expected: { description: "Premier" } });
  });
});

describe("Revue R13 — relecture de la liste", () => {
  it("accès refusé ou session expirée : la liste n'est pas vidée et l'échec est affiché", async () => {
    vi.mocked(reloadDocuments).mockResolvedValue({ success: false, error: "Accès refusé ou session expirée. Rechargez la page." } as never);
    const { container } = open();
    await click(button("Versions"));
    await uploadVersion(container);
    expect(container.querySelectorAll("tbody tr").length).toBe(2);
    expect(screen.getByText(/n.a pas pu être actualisée/)).toBeTruthy();
  });
});

describe("Revue R13 — suppression depuis la fiche avec saisie en cours", () => {
  it("une seule confirmation (la suppression), puis la fiche se ferme", async () => {
    vi.mocked(deleteDocument).mockResolvedValue({ success: true });
    vi.mocked(reloadDocuments).mockResolvedValue({ success: true, data: [b] } as never);
    open();
    await click(button("Éditer"));
    fireEvent.change(description(), { target: { value: "x" } });
    confirmMock.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await click(screen.getAllByRole("button").find((el) => /^Supprimer$/.test(el.textContent ?? ""))!);
    expect(confirmMock).toHaveBeenCalledTimes(1);
    expect((confirmMock.mock.calls[0][0] as { title: string }).title).toBe("Supprimer ce document ?");
    expect(screen.queryByRole("button", { name: "Aperçu" })).toBeNull();
  });
});

describe("Revue R13 — analyse : réponse après changement de fiche", () => {
  it("la liste est relue à la réponse, sans rien afficher sur l'autre fiche", async () => {
    const pending = deferred<unknown>();
    net.mockReturnValueOnce(pending.promise);
    vi.mocked(reloadDocuments).mockResolvedValue({ success: true, data: [a, b] } as never);
    open();
    await click(button("IA"));
    await click(button(/Relancer l.analyse/));
    await click(row("Beta.pdf"));
    expect(reloadDocuments).not.toHaveBeenCalled();
    await act(async () => { pending.resolve({ ok: true, json: async () => ({ summary: "Résumé de Alpha", tags: ["alpha"] }) }); });
    expect(reloadDocuments).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Résumé de Alpha")).toBeNull();
  });
});

describe("Revue R13 — Infos et Chat sur la version affichée", () => {
  it("Taille et date de la version affichée, version nommée ; l'assistant l'annonce", async () => {
    open([{ ...a, fileSize: 1000, versions: [{ ...v2, fileSize: 2560 }] }]);
    await click(button("Infos"));
    expect(screen.getByText("v2 · Nouveau.pdf")).toBeTruthy();
    expect(screen.getByText(/^2,5\s*Ko$/)).toBeTruthy();
    expect(screen.getByText("Version déposée le")).toBeTruthy();
    expect(screen.getByText("01/02/2026")).toBeTruthy();
    await click(button("Chat"));
    expect(screen.getByText(/Questions posées sur la version affichée : v2 · Nouveau\.pdf/)).toBeTruthy();
  });
});
