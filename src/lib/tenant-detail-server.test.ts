// @vitest-environment node
import { expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import { getOptionalSocietyActionContext } from "./action-society";
import { loadTenantDetail } from "./tenant-detail-server";

vi.mock("server-only", () => ({}));
vi.mock("./action-society", () => ({ getOptionalSocietyActionContext: vi.fn() }));

it("ne charge pas la fiche sans droit de lecture des locataires", async () => {
  vi.mocked(getOptionalSocietyActionContext).mockResolvedValue(null);
  await expect(loadTenantDetail("s1", "t1")).resolves.toBeNull();
  expect(getOptionalSocietyActionContext).toHaveBeenCalledWith("s1", {
    minRole: "GESTIONNAIRE", module: "locataires", permission: "read",
  });
  expect(prismaMock.tenant.findFirst).not.toHaveBeenCalled();
});

it("limite la fiche et ses baux non supprimés à la société choisie", async () => {
  vi.mocked(getOptionalSocietyActionContext).mockResolvedValue({
    userId: "u1", societyId: "s1",
  });
  prismaMock.tenant.findFirst.mockResolvedValue(null);
  await loadTenantDetail("s1", "t1");
  expect(prismaMock.tenant.findFirst).toHaveBeenCalledWith(expect.objectContaining({
    where: { id: "t1", societyId: "s1", deletedAt: null },
    include: expect.objectContaining({
      leases: expect.objectContaining({ where: { societyId: "s1", deletedAt: null } }),
    }),
  }));
});
