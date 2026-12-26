// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const { requirePortalAuth } = vi.hoisted(() => ({ requirePortalAuth: vi.fn() }));
vi.mock("@/lib/portal-auth", () => ({ requirePortalAuth }));

import { GET } from "./route";

const TENANT_ROW = { id: "tenant-1", societyId: "society-1", email: "tenant@test.fr", billingEmail: null, mandataires: [] };

describe("GET /api/portal/documents — cloisonnement", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requirePortalAuth.mockResolvedValue({ tenantId: "tenant-1", societyId: "society-1", email: "tenant@test.fr" });
  });

  it("retourne 404 si l'accès portail est révoqué", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue(null);
    const res = await GET();
    expect(res.status).toBe(404);
    expect(prismaMock.lease.findMany).not.toHaveBeenCalled();
    expect(prismaMock.invoice.findMany).not.toHaveBeenCalled();
  });

  it("ne lit que les baux et factures du locataire de la session, dans sa société", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue(TENANT_ROW as never);
    prismaMock.lease.findMany.mockResolvedValue([] as never);
    prismaMock.invoice.findMany.mockResolvedValue([{ id: "inv", fileUrl: "invoices/society-1/f.pdf" }] as never);

    const res = await GET();

    expect(res.status).toBe(200);
    expect((await res.json()).invoices[0].fileUrl).toBe("/api/portal/invoices/inv/pdf");
    expect(prismaMock.tenant.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: "tenant-1", portalAccess: { is: { isActive: true } } }) })
    );
    expect(prismaMock.lease.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { tenantId: "tenant-1", societyId: "society-1", deletedAt: null } })
    );
    expect(prismaMock.invoice.findMany).toHaveBeenCalledWith(
      // A222 : prédicat commun des documents visibles (jamais de brouillon).
      expect.objectContaining({ where: { tenantId: { in: ["tenant-1"] }, societyId: "society-1", status: { not: "BROUILLON" } } })
    );
  });
});
