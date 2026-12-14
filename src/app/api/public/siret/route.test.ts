import { describe, it, expect, vi, beforeEach } from "vitest";

const mockLimit = vi.hoisted(() => vi.fn());
vi.mock("@/lib/rate-limit", () => ({
  getApiRatelimit: () => ({ limit: mockLimit }),
}));

import { GET } from "./route";

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("GET /api/public/siret — limite par IP", () => {
  it("renvoie 429 quand la limite est atteinte, sans appeler l'API tierce", async () => {
    mockLimit.mockResolvedValue({ success: false, reset: Date.now() + 5_000 });
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    const res = await GET(
      new Request("https://app.example.com/api/public/siret?q=12345678901234", {
        headers: { "x-forwarded-for": "198.51.100.4" },
      })
    );

    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBeTruthy();
    expect(mockLimit).toHaveBeenCalledWith("public-siret:198.51.100.4");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("laisse passer la requête sous la limite", async () => {
    mockLimit.mockResolvedValue({ success: true, reset: Date.now() + 5_000 });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ results: [] }) })
    );

    const res = await GET(new Request("https://app.example.com/api/public/siret?q=12345678901234"));
    expect(res.status).toBe(200);
  });
});
