// @vitest-environment jsdom
// Revue R15 (16/12/2026) et audit A597 : enregistrements successifs sans relecture,
// conflit signalé, suivi de lecture IA, résumé sans étiquette.
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DocumentsClient } from "./documents-client";
import { deleteDocument, reloadDocuments, updateDocument } from "@/actions/document";
import { toast } from "sonner";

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
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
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
  vi.mocked(toast.error).mockReset();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });



const description = () => screen.getByPlaceholderText(/Description optionnelle/) as HTMLTextAreaElement;

describe("Revue R15 — enregistrements successifs, relecture échouée", () => {
  it("le second enregistrement n'annule pas le premier et n'affiche pas d'avertissement", async () => {
    vi.mocked(updateDocument).mockResolvedValue({ success: true });
    vi.mocked(reloadDocuments).mockResolvedValue({ success: false, error: "réseau" } as never);
    open();
    await click(button("Éditer"));
    const select = (Array.from(document.querySelectorAll("select")) as HTMLSelectElement[]).find((el) => el.value === "bail")!;
    fireEvent.change(select, { target: { value: "facture" } });
    await click(button("Enregistrer"));
    expect(vi.mocked(updateDocument).mock.calls[0][2]).toEqual({ category: "facture", expected: { category: "bail" } });
    fireEvent.change(description(), { target: { value: "Deuxième saisie" } });
    expect(screen.queryByText(/modifié pendant votre saisie/)).toBeNull();
    await click(button("Enregistrer"));
    expect(vi.mocked(updateDocument).mock.calls[1][2]).toEqual({ description: "Deuxième saisie", expected: { description: "Premier" } });
    expect(select.value).toBe("facture");
  });

  it("modification faite ailleurs : le refus du serveur est affiché tel quel", async () => {
    vi.mocked(updateDocument).mockResolvedValue({
      success: false, data: { conflict: true },
      error: "Ce document a été modifié par ailleurs depuis l'ouverture de la fiche (champs concernés : description).",
    } as never);
    open();
    await click(button("Éditer"));
    fireEvent.change(description(), { target: { value: "x" } });
    await click(button("Enregistrer"));
    expect(screen.getByText(/modifié par ailleurs depuis l.ouverture de la fiche/)).toBeTruthy();
    expect(description().value).toBe("x");
  });

  it("rien de modifié : aucun envoi", async () => {
    open();
    await click(button("Éditer"));
    await click(button("Enregistrer"));
    expect(updateDocument).not.toHaveBeenCalled();
  });
});

describe("Revue R15 — suivi de la lecture automatique", () => {
  const pendingV2 = { ...v2, createdAt: new Date(), aiStatus: "pending", aiSummary: null, aiTags: [] as string[], aiRetryCount: 0 };

  it("échecs de relecture répétés : un seul message", async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(reloadDocuments).mockResolvedValue({ success: false, error: "réseau" } as never);
      open([{ ...a, versions: [pendingV2] }]);
      await click(button("IA"));
      for (let i = 0; i < 3; i++) await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
      expect(reloadDocuments).toHaveBeenCalledTimes(3);
      const messages = vi.mocked(toast.error).mock.calls.map((c) => String(c[0]));
      expect(messages.filter((m) => /lecture automatique/.test(m))).toHaveLength(1);
      expect(messages.filter((m) => /La liste des documents/.test(m))).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("A597 — résumé IA sans étiquette", () => {
  it("le résumé est affiché, sans proposer d'analyser le document comme s'il n'avait pas été lu", async () => {
    open([{ ...a, aiSummary: "Résumé sans étiquette", aiTags: [], aiStatus: "done" }]);
    await click(button("IA"));
    expect(screen.getByText("Résumé sans étiquette")).toBeTruthy();
    expect(screen.queryByText("Aucune analyse IA pour ce document.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Analyser ce document" })).toBeNull();
    expect(button(/Relancer l.analyse/)).toBeTruthy();
  });
});
