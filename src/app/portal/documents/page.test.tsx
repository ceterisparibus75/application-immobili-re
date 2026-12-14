import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const { requirePortalAuth, redirect } = vi.hoisted(() => ({
  requirePortalAuth: vi.fn(),
  redirect: vi.fn((url: string) => {
    throw new Error(`REDIRECT:${url}`);
  }),
}));
vi.mock("@/lib/portal-auth", () => ({ requirePortalAuth }));
vi.mock("next/navigation", () => ({ redirect }));

import PortalDocumentsPage from "./page";

const TENANT_ROW = { id: "tenant-1", societyId: "society-1", email: "tenant@test.fr", billingEmail: null, mandataires: [] };

describe("Portail — page Documents (cloisonnement)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requirePortalAuth.mockResolvedValue({ tenantId: "tenant-1", email: "tenant@test.fr" });
  });

  it("déconnecte une session dont l'accès portail est révoqué", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue(null);
    await expect(PortalDocumentsPage()).rejects.toThrow("REDIRECT:/api/portal/logout");
    expect(prismaMock.document.findMany).not.toHaveBeenCalled();
  });

  it("ne cherche pas les locataires par email et filtre les documents (société, corbeille)", async () => {
    prismaMock.tenant.findFirst.mockResolvedValue(TENANT_ROW as never);
    prismaMock.tenant.findMany.mockResolvedValue([{ id: "tenant-1" }] as never);
    prismaMock.lease.findMany.mockResolvedValue([] as never);
    prismaMock.document.findMany.mockResolvedValue([] as never);
    prismaMock.invoice.findMany.mockResolvedValue([] as never);

    await PortalDocumentsPage();

    expect(prismaMock.tenant.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "tenant-1", societyId: "society-1" } })
    );
    expect(prismaMock.lease.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId: { in: ["tenant-1"] }, societyId: "society-1", deletedAt: null },
      })
    );
    expect(prismaMock.document.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ societyId: "society-1", deletedAt: null }),
      })
    );
    expect(prismaMock.invoice.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ societyId: "society-1" }) })
    );
  });
});
