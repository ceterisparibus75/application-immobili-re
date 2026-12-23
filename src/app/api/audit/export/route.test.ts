import { NextRequest } from "next/server";
import { expect, it, vi } from "vitest";
import { GET } from "./route";

vi.mock("@/lib/api-society", () => ({
  requireActiveSocietyRouteContext: async () => ({ userId: "user-1" }),
}));
vi.mock("@/lib/audit", () => ({
  createAuditLog: vi.fn(),
  getAuditLogsForExport: async () => [{
    id: "log-1",
    createdAt: new Date("2026-01-02T10:00:00Z"),
    user: { name: "=SUM(1,2)", email: "test@example.test" },
    action: "UPDATE",
    entity: "Document",
    entityId: "@exemple",
  }],
}));

it.each([false, true])("neutralise les cellules du journal avant échappement CSV (certification %s)", async certified => {
  const request = new NextRequest(
    `http://localhost/api/audit/export?societyId=c123456789012345678901234&certified=${certified}`,
  );
  const response = await GET(request);
  expect(response.status).toBe(200);
  const csv = await response.text();
  expect(csv).toContain(`"'=SUM(1,2)",test@example.test,UPDATE,Document,'@exemple,`);
  expect(csv.includes("# CERTIFICATION")).toBe(certified);
});
