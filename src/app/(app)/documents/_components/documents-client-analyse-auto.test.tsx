// @vitest-environment jsdom
// Analyse automatique des nouvelles versions (décision du 16/12/2026) : la fiche
// suit la lecture automatique, signale son échec et garde « Analyser la version N ».
import React from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DocumentsClient } from "./documents-client";
import { deleteDocument, reloadDocuments, updateDocument } from "@/actions/document";
import { mockAuthSession } from "@/test/helpers";
import { prismaMock } from "@/test/mocks/prisma";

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


// Déposée à l'instant : une lecture « pending » de plus de 30 min serait tenue pour bloquée.
const pendingV2 = { ...v2, createdAt: new Date(), aiStatus: "pending", aiSummary: null, aiTags: [] as string[], aiRetryCount: 0 };

describe("Analyse automatique d'une nouvelle version", () => {
  it("après le dépôt, la fiche annonce la lecture automatique et garde la lecture de la version 1, signalée comme telle", async () => {
    net.mockResolvedValueOnce({ ok: true, json: async () => ({ success: true, version: { id: "v2", versionNumber: 2, aiStatus: "pending" } }) });
    vi.mocked(reloadDocuments).mockResolvedValue({ success: true, data: [{ ...a, versions: [pendingV2] }] } as never);
    const { container } = open([a, b]);
    await click(button("Versions"));
    await act(async () => {
      fireEvent.change(container.querySelector("input[type=file]")!, { target: { files: [new File(["x"], "Nouveau.pdf", { type: "application/pdf" })] } });
    });
    await click(button("IA"));
    expect(screen.getByText("Lecture automatique de la version 2 en cours…")).toBeTruthy();
    expect(screen.getByText(/porte sur la version 1 \(Alpha\.pdf\)/)).toBeTruthy();
    expect(screen.getByText("Ancienne clause")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Analyser la version 2/ })).toBeNull();
    // Le dépôt n'a lancé aucune analyse depuis le navigateur : le serveur s'en charge.
    expect(net.mock.calls.map((c) => c[0])).toEqual(["/api/documents/upload-version"]);
  });

  it("lecture automatique réussie : le résumé affiché est celui de la version 2", async () => {
    open([{ ...a, versions: [{ ...pendingV2, aiStatus: "done", aiSummary: "Clause de la V2", aiTags: ["v2"] }] }]);
    await click(button("IA"));
    expect(screen.getByText("Clause de la V2")).toBeTruthy();
    expect(screen.queryByText("Ancienne clause")).toBeNull();
  });

  it("pendant la lecture automatique, la fiche se relit d'elle-même", async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(reloadDocuments).mockResolvedValue({ success: true, data: [{ ...a, versions: [{ ...pendingV2, aiStatus: "done", aiSummary: "Clause de la V2", aiTags: ["v2"] }] }] } as never);
      open([{ ...a, versions: [pendingV2] }]);
      await click(button("IA"));
      expect(reloadDocuments).not.toHaveBeenCalled();
      await act(async () => { vi.advanceTimersByTime(15_000); });
      expect(reloadDocuments).toHaveBeenCalledTimes(1);
      expect(screen.getByText("Clause de la V2")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("échec sans essai compté (quota atteint) : l'écran l'indique et « Analyser la version 2 » reste disponible", async () => {
    net.mockResolvedValueOnce({ ok: false, status: 429, json: async () => ({ error: "Quota mensuel d'analyses IA atteint", code: "AI_QUOTA_EXCEEDED" }) });
    open([{ ...a, versions: [{ ...pendingV2, aiStatus: "error", aiRetryCount: 0 }] }]);
    await click(button("IA"));
    const alert = screen.getAllByRole("alert")[0];
    expect(alert.textContent).toMatch(/La lecture de la version 2 n.a pas abouti/);
    expect(alert.textContent).toMatch(/quota mensuel d.analyses IA atteint/);
    expect(screen.getByText("Ancienne clause")).toBeTruthy();
    await click(button(/Analyser la version 2/));
    expect(net.mock.calls[0][0]).toBe("/api/documents/v2/analyze");
    expect(screen.getByText(/L.analyse n.a pas abouti : Quota mensuel d.analyses IA atteint/)).toBeTruthy();
    expect(button(/Analyser la version 2/)).toBeTruthy();
  });

  it("plafond de 3 essais atteint : libellé du plafond, bouton toujours disponible", async () => {
    open([{ ...a, versions: [{ ...pendingV2, aiStatus: "error", aiRetryCount: 3 }] }]);
    await click(button("IA"));
    expect(screen.getAllByRole("alert")[0].textContent).toMatch(/Lecture impossible après 3 essais/);
    expect(button(/Analyser la version 2/)).toBeTruthy();
  });

  it("la recherche de la liste suit le résumé de la dernière version analysée", async () => {
    render(<DocumentsClient societyId="soc" initialDocuments={[{ ...a, versions: [{ ...pendingV2, aiStatus: "done", aiSummary: "Clause de la V2", aiTags: ["v2"] }] }, b] as never} datarooms={[]} />);
    const input = screen.getByPlaceholderText(/Rechercher dans les documents/);
    fireEvent.change(input, { target: { value: "clause de la v2" } });
    expect(screen.getByText("Alpha.pdf")).toBeTruthy();
    expect(screen.queryByText("Beta.pdf")).toBeNull();
    fireEvent.change(input, { target: { value: "ancienne clause" } });
    expect(screen.queryByText("Alpha.pdf")).toBeNull();
  });

  it("l'assistant interroge le fichier de la version affichée", async () => {
    net.mockResolvedValueOnce({ ok: true, json: async () => ({ reply: "Réponse" }) });
    // jsdom ne fournit pas scrollIntoView (défilement du fil de discussion).
    Element.prototype.scrollIntoView = vi.fn();
    open([{ ...a, versions: [pendingV2] }]);
    await click(button("Chat"));
    fireEvent.change(screen.getByPlaceholderText(/Posez une question/), { target: { value: "Quel loyer ?" } });
    await click(button("Envoyer la question"));
    expect(net.mock.calls[0][0]).toBe("/api/documents/v2/chat");
  });
});
