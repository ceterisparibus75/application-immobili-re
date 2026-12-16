/** Journal d'audit de la société : entités techniques absentes des filtres (revue adverse du 16/12/2026). */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const { requireActiveSocietyRouteContext } = vi.hoisted(() => ({ requireActiveSocietyRouteContext: vi.fn() }));
vi.mock("@/lib/api-society", () => ({ requireActiveSocietyRouteContext }));

import { GET } from "./route";

const SOCIETY_ID = "clh3x2z4k0000qh8g7z1y2v3t";

beforeEach(() => {
  requireActiveSocietyRouteContext.mockResolvedValue({ societyId: SOCIETY_ID, userId: "user-1" });
  prismaMock.auditLog.findMany.mockResolvedValue([] as never);
  prismaMock.auditLog.count.mockResolvedValue(0);
});

describe("GET /api/audit", () => {
  it("la liste des entités proposées au filtre exclut les registres techniques", async () => {
    const response = await GET({ nextUrl: new URL(`http://localhost/api/audit?societyId=${SOCIETY_ID}`) } as never);
    expect(response.status).toBe(200);

    const distinctCall = prismaMock.auditLog.findMany.mock.calls.find((call) => {
      const args = call[0] as { distinct?: string[] };
      return args.distinct?.includes("entity");
    });
    expect(distinctCall).toBeDefined();
    const where = (distinctCall![0] as { where: { entity?: { notIn?: string[] } } }).where;
    expect(where.entity?.notIn).toEqual(expect.arrayContaining(["EInvoicingSyncCursor", "DailyDigest"]));
  });
});
