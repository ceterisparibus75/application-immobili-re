// @vitest-environment jsdom
// Recherche sur serveur (décision du 16/12/2026) : le texte extrait ne part plus
// vers la page ; la recherche dans le contenu interroge GET /api/documents/search
// après un délai de saisie, avec indicateur et message d'erreur.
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

const typeSearch = (value: string) =>
  fireEvent.change(screen.getByPlaceholderText(/Rechercher dans les documents/), { target: { value } });
const renderList = (extra: Record<string, unknown> = {}) =>
  render(<DocumentsClient societyId="soc" initialDocuments={[a, b] as never} datarooms={[]} {...extra} />);
const searchCalls = () => net.mock.calls.map((c) => String(c[0])).filter((u) => u.startsWith("/api/documents/search"));

describe("Recherche dans le contenu sur le serveur", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("après 300 ms sans frappe, une seule requête (filtre locataire de la page), indicateur pendant l'attente", async () => {
    net.mockResolvedValue({ ok: true, json: async () => ({ ids: ["a"], limited: false }) });
    renderList({ tenantId: "t1" });
    typeSearch("lo"); typeSearch("loy"); typeSearch("loyer");
    expect(screen.getByRole("status", { name: /Recherche dans le contenu/ })).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(299); });
    expect(searchCalls()).toEqual([]);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(searchCalls()).toEqual(["/api/documents/search?q=loyer&mode=contenu&societyId=soc&tenantId=t1"]);
    expect(screen.queryByRole("status", { name: /Recherche dans le contenu/ })).toBeNull();
    // « loyer » n'est que dans le texte extrait d'Alpha : trouvé par le serveur.
    expect(screen.getByText("Alpha.pdf")).toBeTruthy();
    expect(screen.queryByText("Beta.pdf")).toBeNull();
  });

  it("échec du serveur : message, et les résultats par nom restent affichés", async () => {
    net.mockResolvedValue({ ok: false, status: 500, json: async () => ({ error: "Erreur serveur" }) });
    renderList();
    typeSearch("alpha");
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(screen.getByRole("alert").textContent).toMatch(/La recherche dans le contenu des documents n.a pas abouti \(Erreur serveur\)/);
    expect(screen.getByText("Alpha.pdf")).toBeTruthy();
  });

  it("réponse d'une saisie dépassée : ignorée", async () => {
    let resolveFirst!: (v: unknown) => void;
    net.mockImplementationOnce(() => new Promise((r) => { resolveFirst = r; }))
      .mockResolvedValueOnce({ ok: true, json: async () => ({ ids: ["b"], limited: false }) });
    renderList();
    typeSearch("loyer");
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    typeSearch("charges");
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    await act(async () => { resolveFirst({ ok: true, json: async () => ({ ids: ["a"], limited: false }) }); });
    expect(screen.getByText("Beta.pdf")).toBeTruthy();
    expect(screen.queryByText("Alpha.pdf")).toBeNull();
  });

  it("moins de 2 caractères : aucune requête", async () => {
    renderList();
    typeSearch("a");
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(searchCalls()).toEqual([]);
    expect(screen.queryByRole("status", { name: /Recherche dans le contenu/ })).toBeNull();
  });

  it("limite atteinte : « résultats limités, affinez la recherche »", async () => {
    net.mockResolvedValue({ ok: true, json: async () => ({ ids: ["a", "b"], limited: true }) });
    renderList();
    typeSearch("loyer");
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(screen.getByText(/Résultats limités dans le contenu des documents : affinez la recherche/)).toBeTruthy();
  });
});

describe("CSV GED — contrôle à la remise", () => {
  const csv = () => button(/^CSV$/);
  const allow = (items: Item[] = [a,b]) => ({success:true as const, data:items.map(d => ({...d, societyId:"soc", tenantId:"t1"})) as never});
  const save = vi.fn();
  beforeEach(() => {
    document.cookie="active-society-id=soc; path=/";
    save.mockReset();
    vi.spyOn(HTMLAnchorElement.prototype,"click").mockImplementation(save);
    vi.stubGlobal("URL",class extends URL {
      static createObjectURL = vi.fn(() => "blob:fictif");
      static revokeObjectURL = vi.fn();
    });
  });
  afterEach(() => {
    document.cookie="active-society-id=; Max-Age=0; path=/";
    vi.restoreAllMocks();
  });
  it("annule après retrait du droit même si les lignes sont encore visibles",async()=>{
    vi.mocked(reloadDocuments).mockResolvedValue({success:false,error:"Accès refusé"});
    renderList();
    await click(csv());
    expect(save).not.toHaveBeenCalled();
    expect(reloadDocuments).toHaveBeenCalledOnce();
  });
  it("refuse une pièce disparue ou modifiée et une autre société",async()=>{
    renderList();
    for(const result of [allow([a]),allow([a,{...b,fileName:"Changé.pdf"}]),{success:true as const,data:[a,b].map(d=>({...d,societyId:"autre"})) as never}]){
      vi.mocked(reloadDocuments).mockResolvedValueOnce(result);
      await click(csv());
      expect(save).not.toHaveBeenCalled();
    }
  });
  it.each(["onglet","démontage","filtre"])("abandonne une réponse tardive après changement de %s",async cause=>{
    const late = deferred<ReturnType<typeof allow>>();
    vi.mocked(reloadDocuments).mockReturnValue(late.promise);
    const view=renderList();
    await click(csv());
    if(cause==="onglet") document.cookie="active-society-id=autre; path=/";
    if(cause==="démontage") view.unmount();
    if(cause==="filtre") typeSearch("Alpha");
    await act(async()=>late.resolve(allow()));
    expect(save).not.toHaveBeenCalled();
  });
  it("conserve le locataire et empêche un double clic",async()=>{
    const late=deferred<ReturnType<typeof allow>>();
    vi.mocked(reloadDocuments).mockReturnValue(late.promise);
    renderList({tenantId:"t1"});
    await click(csv()); await click(csv());
    expect(save).not.toHaveBeenCalled();
    expect(reloadDocuments).toHaveBeenCalledExactlyOnceWith("soc",{tenantId:"t1"});
    await act(async()=>late.resolve(allow()));
    expect(save).toHaveBeenCalledOnce();
  });
});
