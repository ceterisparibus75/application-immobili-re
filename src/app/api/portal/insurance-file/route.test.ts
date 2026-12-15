// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const { requirePortalAuth, resolvePortalTenant, download } = vi.hoisted(() => ({
  requirePortalAuth: vi.fn(),
  resolvePortalTenant: vi.fn(),
  download: vi.fn(),
}));

vi.mock("@/lib/portal-auth", () => ({ requirePortalAuth }));
vi.mock("@/lib/portal-tenant", () => ({ resolvePortalTenant }));
vi.mock("@/lib/env", () => ({ env: process.env }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({ storage: { from: vi.fn(() => ({ download })) } })),
}));

import { GET } from "./route";

describe("GET /api/portal/insurance-file (A170)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://supabase.test";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role";
    requirePortalAuth.mockResolvedValue({ tenantId: "tenant-1", email: "tenant@test.fr" });
    resolvePortalTenant.mockResolvedValue({ tenantId: "tenant-1", societyId: "soc-1" });
    download.mockResolvedValue({ data: new Blob(["%PDF-1.7"], { type: "application/pdf" }), error: null });
  });

  it("sert l'attestation du locataire connecté, à chaque consultation, sans lien qui expire", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue({ insuranceStoragePath: "insurance/tenant-1/1766000000000_att.pdf" } as never);

    const response = await GET();

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/pdf");
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.text()).toBe("%PDF-1.7");
    expect(download).toHaveBeenCalledWith("insurance/tenant-1/1766000000000_att.pdf");
    expect(prismaMock.tenant.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "tenant-1", societyId: "soc-1" } })
    );
  });

  it("refuse un chemin qui n'est pas celui d'une attestation de ce locataire", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue({ insuranceStoragePath: "insurance/tenant-2/autre.pdf" } as never);
    expect((await GET()).status).toBe(404);
    expect(download).not.toHaveBeenCalled();
  });

  it("session absente ou accès portail révoqué : 401", async () => {
    resolvePortalTenant.mockResolvedValue(null);
    expect((await GET()).status).toBe(401);
    requirePortalAuth.mockRejectedValue(new Error("no session"));
    expect((await GET()).status).toBe(401);
  });
});
