import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const { requireAuthenticatedActionContext, requireSuperAdmin } = vi.hoisted(() => ({
  requireAuthenticatedActionContext: vi.fn(),
  requireSuperAdmin: vi.fn(),
}));

vi.mock("@/lib/action-auth", () => ({ requireAuthenticatedActionContext }));
vi.mock("@/lib/permissions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/permissions")>()),
  requireSuperAdmin,
}));

import { getAdminSupervision } from "./admin-supervision";
import { TECHNICAL_AUDIT_ENTITIES } from "@/lib/audit";

describe("getAdminSupervision", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireAuthenticatedActionContext.mockResolvedValue({ userId: "user-1" });
    requireSuperAdmin.mockResolvedValue(undefined);
    prismaMock.user.count.mockResolvedValue(0);
    prismaMock.society.count.mockResolvedValue(0);
    prismaMock.userSociety.count.mockResolvedValue(0);
    (prismaMock.subscription.groupBy as unknown as import("vitest").Mock).mockResolvedValue([]);
    (prismaMock.userSociety.groupBy as unknown as import("vitest").Mock).mockResolvedValue([]);
    prismaMock.subscription.findMany.mockResolvedValue([]);
    prismaMock.userSociety.findMany.mockResolvedValue([]);
    prismaMock.user.findMany.mockResolvedValue([]);
    prismaMock.auditLog.findMany.mockResolvedValue([]);
    prismaMock.society.findMany.mockResolvedValue([]);
  });

  it("T08 — conserve les catégories au-delà des plafonds du détail", async () => {
    (prismaMock.subscription.groupBy as unknown as import("vitest").Mock).mockResolvedValue([
      { status: "ACTIVE", _count: { _all: 500 } }, { status: "CANCELED", _count: { _all: 1 } },
    ] as never);
    (prismaMock.userSociety.groupBy as unknown as import("vitest").Mock).mockResolvedValue([
      { role: "LECTURE", _count: { _all: 2000 } }, { role: "GESTIONNAIRE", _count: { _all: 1 } },
    ] as never);
    const { data } = await getAdminSupervision();
    expect(data?.roles.map(x => x.count)).toEqual([2000, 1]);
    expect(data?.subscriptionStatus.map(x => x.count)).toEqual([500, 1]);
  });

  it("relecture R19 — activité récente sans les notes techniques (réservations des rapports programmés)", async () => {
    const result = await getAdminSupervision();

    expect(result.success).toBe(true);
    expect(TECHNICAL_AUDIT_ENTITIES).toContain("ReportScheduleClaim");
    expect(prismaMock.auditLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { entity: { notIn: [...TECHNICAL_AUDIT_ENTITIES] } },
        take: 12,
      })
    );
  });
});
