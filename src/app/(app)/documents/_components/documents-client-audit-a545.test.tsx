// @vitest-environment jsdom
// Audit du 16/12/2026, A545 à A550 (gestion documentaire) : scénarios de l'audit
// rejoués sur le composant réel, inversés (le défaut ne doit plus se produire).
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

describe("A545 — changer de fiche pendant une édition", () => {
  it("la saisie de Alpha n'est jamais envoyée vers Beta : abandon confirmé, Beta repart de ses propres valeurs", async () => {
    vi.mocked(updateDocument).mockResolvedValue({ success: true });
    vi.mocked(reloadDocuments).mockResolvedValue({ success: true, data: [a, b] } as never);
    open();
    await click(button("Éditer"));
    fireEvent.change(screen.getByPlaceholderText(/Description optionnelle/), { target: { value: "Saisie Alpha" } });
    await click(row("Beta.pdf"));

    expect(confirmMock).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(confirmMock.mock.calls[0][0])).toMatch(/Alpha\.pdf/);
    // Le panneau repart de zéro sur Beta : onglet Aperçu, aucun formulaire de Alpha.
    expect(screen.queryByRole("button", { name: "Enregistrer" })).toBeNull();
    expect(screen.getByTitle("Beta.pdf")).toBeTruthy();

    await click(button("Éditer"));
    expect((screen.getByPlaceholderText(/Description optionnelle/) as HTMLTextAreaElement).value).toBe("Second");
    fireEvent.change(screen.getByPlaceholderText(/Description optionnelle/), { target: { value: "Saisie Beta" } });
    await click(button("Enregistrer"));
    expect(updateDocument).toHaveBeenCalledTimes(1);
    expect(vi.mocked(updateDocument).mock.calls[0][1]).toBe("b");
    // Mise à jour partielle (revue R15) : seule la description saisie part, rien de Alpha.
    expect(vi.mocked(updateDocument).mock.calls[0][2]).toEqual({ description: "Saisie Beta", expected: { description: "Second" } });
  });

  it("refus d'abandonner : on reste sur Alpha et l'écriture réelle vise Alpha", async () => {
    confirmMock.mockResolvedValue(false);
    mockAuthSession("GESTIONNAIRE", "soc");
    prismaMock.document.findFirst.mockResolvedValue(a as never);
    prismaMock.document.updateMany.mockResolvedValue({ count: 1 } as never);
    const actual = await vi.importActual<typeof import("@/actions/document")>("@/actions/document");
    vi.mocked(updateDocument).mockImplementation(actual.updateDocument);
    vi.mocked(reloadDocuments).mockResolvedValue({ success: true, data: [a, b] } as never);
    open();
    await click(button("Éditer"));
    fireEvent.change(screen.getByPlaceholderText(/Description optionnelle/), { target: { value: "Saisie Alpha" } });
    await click(row("Beta.pdf"));
    expect((screen.getByPlaceholderText(/Description optionnelle/) as HTMLTextAreaElement).value).toBe("Saisie Alpha");
    await click(button("Enregistrer"));
    const write = prismaMock.document.updateMany.mock.calls.at(-1)![0] as { where: { id: string; societyId: string }; data: { description: string } };
    expect(write.where).toMatchObject({ id: "a", societyId: "soc" });
    expect(write.data.description).toBe("Saisie Alpha");
  });

  it("réponse tardive d'un enregistrement de Alpha : rien ne s'affiche sur la fiche de Beta", async () => {
    const pending = deferred<{ success: boolean; error?: string }>();
    vi.mocked(updateDocument).mockReturnValue(pending.promise as never);
    vi.mocked(reloadDocuments).mockResolvedValue({ success: true, data: [a, b] } as never);
    open();
    await click(button("Éditer"));
    fireEvent.change(screen.getByPlaceholderText(/Description optionnelle/), { target: { value: "Saisie Alpha" } });
    await click(button("Enregistrer"));
    expect(vi.mocked(updateDocument).mock.calls[0][1]).toBe("a");
    await click(row("Beta.pdf"));
    await click(button("Éditer"));
    await act(async () => { pending.resolve({ success: false, error: "Refus tardif sur Alpha" }); });
    expect(screen.queryByText("Refus tardif sur Alpha")).toBeNull();
    expect((screen.getByPlaceholderText(/Description optionnelle/) as HTMLTextAreaElement).value).toBe("Second");
  });

  it("passer à un autre onglet de la même fiche conserve la saisie, toujours protégée au changement de fiche", async () => {
    vi.mocked(updateDocument).mockResolvedValue({ success: true });
    vi.mocked(reloadDocuments).mockResolvedValue({ success: true, data: [a, b] } as never);
    open();
    await click(button("Éditer"));
    fireEvent.change(screen.getByPlaceholderText(/Description optionnelle/), { target: { value: "Saisie Alpha" } });
    await click(button("Infos"));
    expect(screen.queryByRole("button", { name: "Enregistrer" })).toBeNull();
    await click(button("Aperçu"));
    await click(button("Éditer"));
    expect((screen.getByPlaceholderText(/Description optionnelle/) as HTMLTextAreaElement).value).toBe("Saisie Alpha");
    expect(confirmMock).not.toHaveBeenCalled();
    // Saisie toujours non enregistrée depuis un autre onglet : le changement de fiche demande confirmation.
    await click(button("Infos"));
    confirmMock.mockResolvedValue(false);
    await click(row("Beta.pdf"));
    expect(confirmMock).toHaveBeenCalledTimes(1);
    await click(button("Éditer"));
    await click(button("Enregistrer"));
    expect(vi.mocked(updateDocument).mock.calls[0][1]).toBe("a");
    expect(vi.mocked(updateDocument).mock.calls[0][2]).toMatchObject({ description: "Saisie Alpha" });
  });

  it("sans saisie en cours, le changement de fiche ne demande rien", async () => {
    open();
    await click(button("Éditer"));
    await click(row("Beta.pdf"));
    expect(confirmMock).not.toHaveBeenCalled();
    expect(screen.getByTitle("Beta.pdf")).toBeTruthy();
  });
});

describe("A546 — résumé IA d'une autre fiche", () => {
  it("analyse de Alpha terminée puis ouverture de Beta : Beta affiche son propre résumé", async () => {
    net.mockResolvedValueOnce({ ok: true, json: async () => ({ summary: "Résumé de Alpha", tags: ["alpha"] }) });
    open();
    await click(button("IA"));
    await click(button(/Relancer l.analyse/));
    expect(screen.getByText("Résumé de Alpha")).toBeTruthy();
    await click(row("Beta.pdf"));
    await click(button("IA"));
    expect(screen.queryByText("Résumé de Alpha")).toBeNull();
    expect(screen.getByText("Clause Beta")).toBeTruthy();
  });

  it("réponse d'analyse de Alpha arrivée après l'ouverture de Beta : ignorée", async () => {
    const pending = deferred<unknown>();
    net.mockReturnValueOnce(pending.promise);
    open();
    await click(button("IA"));
    await click(button(/Relancer l.analyse/));
    await click(row("Beta.pdf"));
    await click(button("IA"));
    await act(async () => { pending.resolve({ ok: true, json: async () => ({ summary: "Résumé de Alpha", tags: ["alpha"] }) }); });
    expect(screen.queryByText("Résumé de Alpha")).toBeNull();
    expect(screen.getByText("Clause Beta")).toBeTruthy();
    expect(net.mock.calls[0][0]).toBe("/api/documents/a/analyze");
  });
});

describe("A547 — l'analyse porte sur la version affichée", () => {
  it("aperçu de la version 2 : la relance vise la version 2 et l'analyse de la version 1 est signalée comme telle", async () => {
    net.mockResolvedValueOnce({ ok: true, json: async () => ({ summary: "Clause de la V2", tags: ["v2"] }) });
    open([{ ...a, versions: [v2] }]);
    expect(screen.getByTitle("Nouveau.pdf").getAttribute("src")).toBe("/v2.pdf");
    await click(button("IA"));
    expect(screen.getByText(/porte sur la version 1 \(Alpha\.pdf\)/)).toBeTruthy();
    await click(button(/Analyser la version 2/));
    expect(net.mock.calls[0][0]).toBe("/api/documents/v2/analyze");
    expect(screen.getByText("Clause de la V2")).toBeTruthy();
    expect(screen.queryByText("Ancienne clause")).toBeNull();
    expect(screen.getByText(/Version analysée : v2 · Nouveau\.pdf/)).toBeTruthy();
  });

  it("version 2 déjà analysée : son résumé remplace celui de la version 1", async () => {
    open([{ ...a, versions: [{ ...v2, aiSummary: "Clause de la V2", aiTags: ["v2"], aiStatus: "done" }] }]);
    await click(button("IA"));
    expect(screen.getByText("Clause de la V2")).toBeTruthy();
    expect(screen.queryByText("Ancienne clause")).toBeNull();
  });
});

describe("A548 — actualisation après dépôt d'une version", () => {
  const upload = async (container: HTMLElement) => {
    await act(async () => {
      fireEvent.change(container.querySelector("input[type=file]")!, { target: { files: [new File(["test"], "Nouveau.pdf", { type: "application/pdf" })] } });
    });
  };

  it("relit la liste par reloadDocuments avec le filtre de la page : l'aperçu présente la nouvelle version", async () => {
    net.mockResolvedValueOnce({ ok: true, json: async () => ({ success: true, version: { id: "v2", versionNumber: 2 } }) });
    vi.mocked(reloadDocuments).mockResolvedValue({ success: true, data: [{ ...a, versions: [v2] }] } as never);
    const { container } = open([a, b], { tenantId: "t1" });
    await click(button("Versions"));
    await upload(container);
    expect(net).toHaveBeenCalledTimes(1);
    expect(net.mock.calls[0][0]).toBe("/api/documents/upload-version");
    expect(reloadDocuments).toHaveBeenCalledWith("soc", { tenantId: "t1" });
    await click(button("Aperçu"));
    expect(screen.getByTitle("Nouveau.pdf").getAttribute("src")).toBe("/v2.pdf");
  });

  it("échec de la relecture : erreur affichée et nouvelle lecture sans second dépôt", async () => {
    net.mockResolvedValueOnce({ ok: true, json: async () => ({ success: true, version: { id: "v2", versionNumber: 2 } }) });
    vi.mocked(reloadDocuments).mockRejectedValueOnce(new Error("réseau")).mockResolvedValueOnce({ success: true, data: [{ ...a, versions: [v2] }] } as never);
    const { container } = open();
    await click(button("Versions"));
    await upload(container);
    expect(screen.getByText(/La version est déposée, mais la fiche n.a pas pu être actualisée/)).toBeTruthy();
    await click(button("Actualiser"));
    expect(net).toHaveBeenCalledTimes(1);
    expect(reloadDocuments).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/n.a pas pu être actualisée/)).toBeNull();
    await click(button("Aperçu"));
    expect(screen.getByTitle("Nouveau.pdf")).toBeTruthy();
  });
});

describe("A549 — case de sélection individuelle", () => {
  const renderList = () => render(<DocumentsClient societyId="soc" initialDocuments={[a, b] as never} datarooms={[]} />);

  it("un clic sur la case coche la ligne, un second la décoche", async () => {
    renderList();
    const checks = screen.getAllByRole("checkbox");
    await click(checks[1]);
    expect(checks[1].getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText("1 sélectionné")).toBeTruthy();
    await click(checks[1]);
    expect(checks[1].getAttribute("aria-checked")).toBe("false");
    await click(checks[0]);
    expect(screen.getAllByRole("checkbox").slice(1).map((c) => c.getAttribute("aria-checked"))).toEqual(["true", "true"]);
  });

  it("un clic dans la cellule autour de la case coche la ligne sans ouvrir la fiche", async () => {
    renderList();
    const cell = screen.getAllByRole("checkbox")[1].closest("td")!;
    await click(cell);
    expect(screen.getAllByRole("checkbox")[1].getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByRole("button", { name: "Aperçu" })).toBeNull();
  });

  it("au clavier (barre d'espace) la case se coche", async () => {
    const user = userEvent.setup();
    renderList();
    const check = screen.getAllByRole("checkbox")[1];
    check.focus();
    await user.keyboard(" ");
    expect(check.getAttribute("aria-checked")).toBe("true");
  });

  it("en grille, un clic sur la case coche la carte", async () => {
    renderList();
    await click(button("Affichage en grille"));
    const check = screen.getAllByRole("checkbox")[0];
    await click(check);
    expect(check.getAttribute("aria-checked")).toBe("true");
    await click(check.parentElement!);
    expect(check.getAttribute("aria-checked")).toBe("false");
  });
});

describe("A550 — suppression groupée avec refus", () => {
  it("annonce supprimés et refusés avec la raison, et garde sélectionné le document refusé", async () => {
    vi.mocked(deleteDocument).mockImplementation(async (_s: string, id: string) =>
      id === "a" ? { success: true } : { success: false, error: "Échec sur Beta" });
    vi.mocked(reloadDocuments).mockResolvedValue({ success: true, data: [b] } as never);
    render(<DocumentsClient societyId="soc" initialDocuments={[a, b] as never} datarooms={[]} />);
    await click(screen.getAllByRole("checkbox")[0]);
    await click(button("Supprimer"));
    expect(deleteDocument).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("Alpha.pdf")).toBeNull();
    const report = screen.getByRole("alert");
    expect(within(report).getByText(/1 document supprimé, 1 refusé/)).toBeTruthy();
    expect(within(report).getByText(/Beta\.pdf : Échec sur Beta/)).toBeTruthy();
    expect(screen.getAllByRole("checkbox")[1].getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText("1 sélectionné")).toBeTruthy();
  });

  it("une action qui lève une exception est comptée comme refusée", async () => {
    vi.mocked(deleteDocument).mockRejectedValue(new Error("coupure"));
    vi.mocked(reloadDocuments).mockResolvedValue({ success: true, data: [a, b] } as never);
    render(<DocumentsClient societyId="soc" initialDocuments={[a, b] as never} datarooms={[]} />);
    await click(screen.getAllByRole("checkbox")[0]);
    await click(button("Supprimer"));
    expect(within(screen.getByRole("alert")).getByText(/0 document supprimé, 2 refusés/)).toBeTruthy();
    expect(screen.getByText("2 sélectionnés")).toBeTruthy();
  });
});

vi.mock("next/headers", () => ({ cookies: async () => ({ get: (name: string) => name === "active-society-id" ? { value: "soc" } : undefined }) }));
