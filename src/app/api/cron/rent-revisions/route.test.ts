import { beforeEach, describe, expect, it, vi } from "vitest";

const { detectPendingRevisions, runRevisionIntegrityChecks } = vi.hoisted(() => ({
  detectPendingRevisions: vi.fn(),
  runRevisionIntegrityChecks: vi.fn(),
}));

vi.mock("@/lib/rent-revision-detection", () => ({ detectPendingRevisions }));
vi.mock("@/lib/rent-revision-integrity-runner", () => ({ runRevisionIntegrityChecks }));
vi.mock("@/lib/env", () => ({ env: process.env }));

import { GET } from "./route";

beforeEach(() => {
  vi.clearAllMocks();
  process.env.CRON_SECRET = "cron-secret";
  detectPendingRevisions.mockResolvedValue({ created: 0, errors: [] });
  runRevisionIntegrityChecks.mockResolvedValue({ checked: 0, withIssues: 0, issues: 0, errors: [] });
});

describe("GET /api/cron/rent-revisions", () => {
  it("retourne 401 si CRON_SECRET non configuré ou header manquant", async () => {
    delete process.env.CRON_SECRET;
    const response = await GET(new Request("http://localhost/api/cron/rent-revisions") as never);
    expect(response.status).toBe(401);
    process.env.CRON_SECRET = "cron-secret";
  });

  it("retourne 401 si Authorization incorrect", async () => {
    const response = await GET(
      new Request("http://localhost/api/cron/rent-revisions", {
        headers: { Authorization: "Bearer wrong" },
      }) as never
    );
    expect(response.status).toBe(401);
  });

  it("délègue à detectPendingRevisions et retourne les résultats", async () => {
    detectPendingRevisions.mockResolvedValue({ created: 5, errors: [] });

    const response = await GET(
      new Request("http://localhost/api/cron/rent-revisions", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body).toEqual({
      success: true,
      outcome: "success",
      created: 5,
      errors: [],
      integrity: { checked: 0, withIssues: 0, issues: 0, errors: 0 },
    });
    expect(detectPendingRevisions).toHaveBeenCalledOnce();
  });

  it("lance le contrôle de cohérence après la détection, à la même date", async () => {
    const order: string[] = [];
    detectPendingRevisions.mockImplementation(async () => {
      order.push("detect");
      return { created: 1, errors: [] };
    });
    runRevisionIntegrityChecks.mockImplementation(async () => {
      order.push("integrity");
      return { checked: 4, withIssues: 2, issues: 3, errors: ["Bail x : boom"] };
    });

    const response = await GET(
      new Request("http://localhost/api/cron/rent-revisions", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    const body = await response.json();
    expect(order).toEqual(["detect", "integrity"]);
    expect(body.integrity).toEqual({ checked: 4, withIssues: 2, issues: 3, errors: 1 });
    const detectNow = detectPendingRevisions.mock.calls[0][0].now;
    expect(runRevisionIntegrityChecks.mock.calls[0][0].now).toBe(detectNow);
  });

  it("retourne 500 si detectPendingRevisions lève une exception", async () => {
    detectPendingRevisions.mockRejectedValue(new Error("Unexpected error"));

    const response = await GET(
      new Request("http://localhost/api/cron/rent-revisions", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body.error).toContain("révisions");
  });
});
