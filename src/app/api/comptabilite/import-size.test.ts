// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { requireActiveSocietyRouteContext } = vi.hoisted(() => ({
  requireActiveSocietyRouteContext: vi.fn(),
}));

vi.mock("@/lib/api-society", () => ({ requireActiveSocietyRouteContext }));

import { POST as importPlan } from "./import-plan/route";
import { POST as importGrandLivre } from "./import-grand-livre/route";

function bigUpload(url: string, size: number, declared?: number) {
  const form = new FormData();
  form.append("file", new File([new Uint8Array(size)], "plan.csv", { type: "text/csv" }));
  const headers: Record<string, string> = {};
  if (declared !== undefined) headers["content-length"] = String(declared);
  return new NextRequest(url, { method: "POST", body: form, headers });
}

describe("imports comptables — taille maximale", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireActiveSocietyRouteContext.mockResolvedValue({ societyId: "soc-1", userId: "user-1" });
  });

  it("refuse un plan comptable de plus de 10 Mo", async () => {
    const res = await importPlan(
      bigUpload("http://localhost/api/comptabilite/import-plan", 10 * 1024 * 1024 + 1)
    );
    expect(res.status).toBe(413);
  });

  it("refuse un grand livre de plus de 10 Mo", async () => {
    const res = await importGrandLivre(
      bigUpload("http://localhost/api/comptabilite/import-grand-livre", 10 * 1024 * 1024 + 1)
    );
    expect(res.status).toBe(413);
  });

  it("refuse dès l'en-tête Content-Length annoncé trop grand", async () => {
    const res = await importPlan(
      bigUpload("http://localhost/api/comptabilite/import-plan", 10, 50 * 1024 * 1024)
    );
    expect(res.status).toBe(413);
  });
});
