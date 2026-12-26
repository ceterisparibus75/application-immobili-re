// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const { requirePortalAuth, resolvePortalTenant, storage } = vi.hoisted(() => ({
  requirePortalAuth: vi.fn(),
  resolvePortalTenant: vi.fn(),
  storage: { download: vi.fn() },
}));

vi.mock("@/lib/portal-auth", () => ({ requirePortalAuth }));
vi.mock("@/lib/portal-tenant", () => ({ resolvePortalTenant }));
vi.mock("@/lib/env", () => ({ env: process.env }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({ storage: { from: vi.fn(() => storage) } })),
}));

import { GET } from "./route";

const call = (id: string) => GET(new Request(`http://localhost/api/portal/leases/${id}/file`) as never, { params: Promise.resolve({ id }) });

describe("GET /api/portal/leases/[id]/file (A221)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://supabase.test";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role";
    requirePortalAuth.mockResolvedValue({ tenantId: "tenant-1", email: "tenant@test.fr" });
    resolvePortalTenant.mockResolvedValue({ tenantId: "tenant-1", societyId: "soc-1", email: "tenant@test.fr" });
    storage.download.mockResolvedValue({ data: new Blob(["%PDF-1.7"]), error: null });
  });

  it("anti-IDOR : bail du locataire de la session, dans sa société, non supprimé", async () => {
    prismaMock.lease.findFirst.mockResolvedValue(null);
    const response = await call("lease-autre");
    expect(response.status).toBe(404);
    expect(prismaMock.lease.findFirst.mock.calls[0][0]?.where).toEqual({
      id: "lease-autre", tenantId: "tenant-1", societyId: "soc-1", deletedAt: null,
    });
  });

  it("écarte un fichier sans signature PDF", async () => {
    storage.download.mockResolvedValue({ data: new Blob(["texte"]), error: null });
    prismaMock.lease.findFirst.mockResolvedValue({
      leaseFileStoragePath: "documents/soc-1/leases/lease-1/1_bail.pdf",
    } as never);
    expect((await call("lease-1")).status).toBe(415);
  });

  it("contrat relu dans le stockage (chemin brut), sans cache partagé", async () => {
    prismaMock.lease.findFirst.mockResolvedValue({
      leaseFileStoragePath: "documents/soc-1/leases/lease-1/1_bail.pdf",
      leaseFileUrl: "https://supabase.test/storage/v1/object/sign/documents/documents/soc-1/leases/lease-1/1_bail.pdf?token=perime",
    } as never);
    const response = await call("lease-1");
    expect(response.status).toBe(200);
    expect(storage.download).toHaveBeenCalledWith("documents/soc-1/leases/lease-1/1_bail.pdf");
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("ancien bail avec seulement l'URL signée : chemin extrait de l'URL", async () => {
    prismaMock.lease.findFirst.mockResolvedValue({
      leaseFileStoragePath: null,
      leaseFileUrl: "https://supabase.test/storage/v1/object/sign/documents/documents/soc-1/leases/lease-1/1_bail.pdf?token=perime",
    } as never);
    await call("lease-1");
    expect(storage.download).toHaveBeenCalledWith("documents/soc-1/leases/lease-1/1_bail.pdf");
  });

  it("aucun contrat : 404", async () => {
    prismaMock.lease.findFirst.mockResolvedValue({ leaseFileStoragePath: null, leaseFileUrl: null } as never);
    expect((await call("lease-1")).status).toBe(404);
  });

  it("stockage non configuré : 503 explicite (essai de bout en bout du 16/12/2026)", async () => {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    prismaMock.lease.findFirst.mockResolvedValue({ leaseFileStoragePath: "documents/soc-1/leases/lease-1/1_bail.pdf", leaseFileUrl: null } as never);
    const response = await call("lease-1");
    expect(response.status).toBe(503);
    expect(storage.download).not.toHaveBeenCalled();
  });
});
