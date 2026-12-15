import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchWithRateLimitRetry, rateLimitWaitMs } from "./fetch-rate-limit-retry";

function res(status: number, retryAfter?: string): Response {
  const headers = new Headers();
  if (retryAfter !== undefined) headers.set("Retry-After", retryAfter);
  return new Response(null, { status, headers });
}

describe("rateLimitWaitMs", () => {
  it("429 du limiteur : attente indiquée par Retry-After", () => {
    expect(rateLimitWaitMs(res(429, "3"), 0)).toBe(3000);
  });

  it("attente bornée entre 1 s et 15 s", () => {
    expect(rateLimitWaitMs(res(429, "120"), 0)).toBe(15_000);
    expect(rateLimitWaitMs(res(429, "0"), 0)).toBe(1000);
  });

  it("Retry-After illisible : attente croissante", () => {
    expect(rateLimitWaitMs(res(429, "bientôt"), 2)).toBe(4000);
  });

  it("429 sans Retry-After (quota quotidien) : pas de nouvel essai", () => {
    expect(rateLimitWaitMs(res(429), 0)).toBeNull();
  });

  it("autres statuts : pas de nouvel essai", () => {
    expect(rateLimitWaitMs(res(200), 0)).toBeNull();
    expect(rateLimitWaitMs(res(503, "2"), 0)).toBeNull();
  });
});

describe("fetchWithRateLimitRetry", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("recommence après un 429 du limiteur puis rend la réponse", async () => {
    const responses = [res(429, "1"), res(200)];
    const fetchStub = vi.fn(async () => responses.shift() as Response);
    vi.stubGlobal("fetch", fetchStub);
    const waits: number[] = [];
    const r = await fetchWithRateLimitRetry("/api/x", { method: "POST" }, {
      sleep: async (ms) => { waits.push(ms); },
    });
    expect(r.status).toBe(200);
    expect(fetchStub).toHaveBeenCalledTimes(2);
    expect(waits).toEqual([1000]);
  });

  it("nombre de nouveaux essais plafonné", async () => {
    const fetchStub = vi.fn(async () => res(429, "1"));
    vi.stubGlobal("fetch", fetchStub);
    const r = await fetchWithRateLimitRetry("/api/x", undefined, { maxRetries: 2, sleep: async () => {} });
    expect(r.status).toBe(429);
    expect(fetchStub).toHaveBeenCalledTimes(3);
  });

  it("quota dépassé (429 sans Retry-After) : un seul appel", async () => {
    const fetchStub = vi.fn(async () => res(429));
    vi.stubGlobal("fetch", fetchStub);
    const r = await fetchWithRateLimitRetry("/api/x", undefined, { sleep: async () => {} });
    expect(r.status).toBe(429);
    expect(fetchStub).toHaveBeenCalledTimes(1);
  });
});
