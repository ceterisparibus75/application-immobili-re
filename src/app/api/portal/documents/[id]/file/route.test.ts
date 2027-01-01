// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const { requirePortalAuth, resolvePortalTenant, storage, fetchSpy } = vi.hoisted(() => ({
  requirePortalAuth: vi.fn(),
  resolvePortalTenant: vi.fn(),
  storage: { download: vi.fn() },
  fetchSpy: vi.fn(),
}));

vi.mock("@/lib/portal-auth", () => ({ requirePortalAuth }));
vi.mock("@/lib/portal-tenant", () => ({ resolvePortalTenant }));
vi.mock("@/lib/env", () => ({ env: process.env }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({ storage: { from: vi.fn(() => storage) } })),
}));

import { GET } from "./route";

const call = (id: string) => GET(new Request(`http://localhost/api/portal/documents/${id}/file`) as never, { params: Promise.resolve({ id }) });

const SIGNED = "https://supabase.test/storage/v1/object/sign/documents/documents/soc-1/tenants/tenant-1/1_bail.pdf?token=expire";

const grant = { societyId: "soc-1", tenantId: "tenant-1", email: "tenant@test.fr", documentId: "doc-1",
  versionId: "doc-1", grantedAt: new Date(0), expiresAt: null, revokedAt: null, evidenceId: "preuve" };

describe("GET /api/portal/documents/[id]/file (A221)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.portalDocumentGrant.findMany.mockResolvedValue([grant]);
    vi.stubGlobal("fetch", fetchSpy);
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://supabase.test";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role";
    requirePortalAuth.mockResolvedValue({ tenantId: "tenant-1", email: "tenant@test.fr" });
    resolvePortalTenant.mockResolvedValue({ tenantId: "tenant-1", societyId: "soc-1", email: "tenant@test.fr" });
    storage.download.mockResolvedValue({ data: new Blob([new Uint8Array([37, 80, 68, 70])], { type: "application/pdf" }), error: null });
  });

  it("session absente ou révoquée : 401, aucune lecture", async () => {
    resolvePortalTenant.mockResolvedValue(null);
    const response = await call("doc-1");
    expect(response.status).toBe(401);
    expect(prismaMock.document.findFirst).not.toHaveBeenCalled();
  });

  it("anti-IDOR : le document est cherché dans la société, chez le locataire ou ses baux, hors corbeille", async () => {
    prismaMock.document.findFirst.mockResolvedValue(null);
    const response = await call("doc-autre");
    expect(response.status).toBe(404);
    const where = prismaMock.document.findFirst.mock.calls[0][0]?.where;
    expect(where).toMatchObject({ id: "doc-autre", societyId: "soc-1", deletedAt: null, versionOf: null });
    expect(where?.OR).toEqual([
      { tenantId: "tenant-1" },
      { lease: { tenantId: "tenant-1", societyId: "soc-1", deletedAt: null } },
    ]);
    expect(storage.download).not.toHaveBeenCalled();
  });

  it("relit le fichier dans le stockage à chaque consultation, jamais l'URL signée enregistrée", async () => {
    prismaMock.document.findFirst.mockResolvedValue({
      id: "doc-1", societyId: "soc-1", fileName: "bail.pdf", fileUrl: SIGNED, storagePath: "documents/soc-1/tenants/tenant-1/1_bail.pdf",
      versionNumber: 1, mimeType: "application/pdf", versions: [],
    } as never);

    const response = await call("doc-1");

    expect(response.status).toBe(200);
    expect(prismaMock.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      societyId: "soc-1", entityId: "doc-1",
      details: { event: "PORTAL_VIEW", tenantId: "tenant-1", result: "served" },
    }) });
    expect(storage.download).toHaveBeenCalledWith("documents/soc-1/tenants/tenant-1/1_bail.pdf");
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(response.headers.get("Content-Type")).toBe("application/pdf");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([37, 80, 68, 70]));
  });

  it("révocation pendant le téléchargement, aucun octet remis", async () => {
    prismaMock.document.findFirst.mockResolvedValue({
      id: "doc-1", societyId: "soc-1", fileName: "bail.pdf", storagePath: "documents/soc-1/bail.pdf",
      versionNumber: 1, versions: [],
    } as never);
    prismaMock.portalDocumentGrant.findMany.mockResolvedValueOnce([grant]).mockResolvedValue([]);
    const response = await call("doc-1");
    expect(storage.download).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain("PDF");
    expect(prismaMock.auditLog.create).not.toHaveBeenCalled();
  });

  it("ancien document sans chemin brut : chemin retrouvé dans l'URL signée de notre stockage", async () => {
    prismaMock.document.findFirst.mockResolvedValue({
      id: "doc-1", societyId: "soc-1", fileName: "bail.pdf", fileUrl: SIGNED, storagePath: null, versionNumber: 1, mimeType: null, versions: [],
    } as never);
    await call("doc-1");
    expect(storage.download).toHaveBeenCalledWith("documents/soc-1/tenants/tenant-1/1_bail.pdf");
  });

  it("document versionné : la dernière version est servie", async () => {
    prismaMock.document.findFirst.mockResolvedValue({
      id: "doc-1", societyId: "soc-1", fileName: "bail.pdf", fileUrl: "x", storagePath: "documents/soc-1/v1.pdf", versionNumber: 1, mimeType: "application/pdf",
      versions: [{ id: "doc-1b", societyId: "soc-1", fileName: "bail-v2.pdf", fileUrl: "y", storagePath: "documents/soc-1/v2.pdf", versionNumber: 2, mimeType: "application/pdf" }],
    } as never);
    expect((await call("doc-1")).status).toBe(404);
    expect(storage.download).not.toHaveBeenCalled();
    prismaMock.portalDocumentGrant.findMany.mockResolvedValue([{ ...grant, versionId: "doc-1b" }]);
    expect((await call("doc-1")).status).toBe(200);
    expect(storage.download).toHaveBeenCalledWith("documents/soc-1/v2.pdf");
    prismaMock.portalDocumentGrant.findMany.mockResolvedValue([{ ...grant, versionId: "doc-1b", revokedAt: new Date() }]);
    expect((await call("doc-1")).status).toBe(404);
    expect(storage.download).toHaveBeenCalledTimes(1);
  });

  it("chemin hors de la société : jamais servi", async () => {
    prismaMock.document.findFirst.mockResolvedValue({
      id: "doc-1", societyId: "soc-1", fileName: "x.pdf", fileUrl: "documents/soc-2/x.pdf", storagePath: "documents/soc-2/x.pdf",
      versionNumber: 1, mimeType: null, versions: [],
    } as never);
    const response = await call("doc-1");
    expect(response.status).toBe(404);
    expect(storage.download).not.toHaveBeenCalled();
  });

  it("stockage non configuré : 503 explicite, pas « Fichier introuvable » (essai de bout en bout du 16/12/2026)", async () => {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    prismaMock.document.findFirst.mockResolvedValue({
      id: "doc-1", societyId: "soc-1", fileName: "bail.pdf", fileUrl: "x", storagePath: "documents/soc-1/bail.pdf", versionNumber: 1, mimeType: "application/pdf", versions: [],
    } as never);
    const response = await call("doc-1");
    expect(response.status).toBe(503);
    expect((await response.json()).error).toMatch(/Stockage non configuré/);
    expect(storage.download).not.toHaveBeenCalled();
  });
});
