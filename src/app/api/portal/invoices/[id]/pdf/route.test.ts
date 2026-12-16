// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const { requirePortalAuth, resolvePortalTenant } = vi.hoisted(() => ({
  requirePortalAuth: vi.fn(),
  resolvePortalTenant: vi.fn(),
}));
vi.mock("@/lib/portal-auth", () => ({ requirePortalAuth }));
vi.mock("@/lib/portal-tenant", () => ({ resolvePortalTenant }));
vi.mock("@/lib/env", () => ({ env: process.env }));

import { GET } from "./route";

describe("GET /api/portal/invoices/[id]/pdf (A222)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requirePortalAuth.mockResolvedValue({ tenantId: "tenant-1", email: "tenant@test.fr" });
    resolvePortalTenant.mockResolvedValue({ tenantId: "tenant-1", societyId: "soc-1", email: "tenant@test.fr" });
  });

  it("un brouillon n'est jamais téléchargeable : même prédicat que la page Documents", async () => {
    prismaMock.invoice.findFirst.mockResolvedValue(null);
    const response = await GET(new Request("http://localhost") as never, { params: Promise.resolve({ id: "inv-1" }) });
    expect(response.status).toBe(404);
    expect(prismaMock.invoice.findFirst.mock.calls[0][0]?.where).toEqual({
      id: "inv-1",
      societyId: "soc-1",
      tenantId: { in: ["tenant-1"] },
      status: { not: "BROUILLON" },
    });
  });
});
