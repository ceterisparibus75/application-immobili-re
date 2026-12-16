// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const redisState = vi.hoisted(() => ({ enabled: false, store: new Map<string, unknown>(), fail: false }));
const fakeRedis = vi.hoisted(() => ({
  mget: vi.fn(async (...keys: string[]) => {
    if (redisState.fail) throw new Error("Upstash indisponible");
    return keys.map((k) => redisState.store.get(k) ?? null);
  }),
  set: vi.fn(async (key: string, value: unknown) => {
    redisState.store.set(key, JSON.parse(JSON.stringify(value)));
    return "OK";
  }),
  del: vi.fn(async (key: string) => {
    redisState.store.delete(key);
    return 1;
  }),
  incr: vi.fn(async (key: string) => {
    const next = Number(redisState.store.get(key) ?? 0) + 1;
    redisState.store.set(key, next);
    return next;
  }),
}));
vi.mock("@/lib/rate-limit", () => ({ getRateLimitRedis: () => (redisState.enabled ? fakeRedis : null) }));
vi.mock("@/lib/non-blocking-log", () => ({ reportError: vi.fn() }));

import { checkApiAccess } from "@/lib/plan-limits";
import {
  API_ACCESS_ALLOWED_TTL_MS,
  API_ACCESS_DENIED_TTL_MS,
  checkApiAccessCached,
  invalidateApiAccessCache,
  resetApiAccessMemoryCacheForTests,
} from "./access-cache";

const DENIED = { allowed: false as const, code: "PLAN_REQUIRED" as const, message: "Offre Enterprise requise." };

beforeEach(() => {
  resetApiAccessMemoryCacheForTests();
  redisState.store.clear();
  redisState.fail = false;
  vi.mocked(checkApiAccess).mockReset();
  vi.mocked(checkApiAccess).mockResolvedValue({ allowed: true });
});

afterEach(() => {
  vi.useRealTimers();
});

describe.each([
  ["mémoire de l'instance", false],
  ["Upstash Redis (partagé)", true],
])("cache du contrôle d'offre — %s", (_label, useRedis) => {
  beforeEach(() => {
    redisState.enabled = useRedis;
  });

  it("un seul contrôle pour des appels répétés de la même société", async () => {
    await checkApiAccessCached("soc-a");
    await checkApiAccessCached("soc-a");
    await checkApiAccessCached("soc-a");
    expect(checkApiAccess).toHaveBeenCalledTimes(1);
  });

  it("clé du cache = société : le résultat d'une société n'est jamais servi à une autre", async () => {
    vi.mocked(checkApiAccess).mockImplementation(async (id: string) => (id === "soc-b" ? DENIED : { allowed: true }));
    expect(await checkApiAccessCached("soc-a")).toEqual({ allowed: true });
    expect(await checkApiAccessCached("soc-b")).toEqual(DENIED);
    expect(await checkApiAccessCached("soc-a")).toEqual({ allowed: true });
    expect(await checkApiAccessCached("soc-b")).toEqual(DENIED);
    expect(vi.mocked(checkApiAccess).mock.calls).toEqual([["soc-a"], ["soc-b"]]);
  });

  it("invalidation d'une société (révocation de clé) : nouveau contrôle pour elle seule", async () => {
    await checkApiAccessCached("soc-a");
    await checkApiAccessCached("soc-b");
    await invalidateApiAccessCache("soc-a");
    await checkApiAccessCached("soc-a");
    await checkApiAccessCached("soc-b");
    expect(vi.mocked(checkApiAccess).mock.calls).toEqual([["soc-a"], ["soc-b"], ["soc-a"]]);
  });

  it("changement d'offre (invalidation globale) : l'accès retiré est vu tout de suite", async () => {
    expect(await checkApiAccessCached("soc-a")).toEqual({ allowed: true });
    vi.mocked(checkApiAccess).mockResolvedValue(DENIED);
    await invalidateApiAccessCache();
    expect(await checkApiAccessCached("soc-a")).toEqual(DENIED);
  });
});

describe("durées de vie", () => {
  beforeEach(() => {
    redisState.enabled = false;
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-18T10:00:00Z"));
  });

  it(`accès accordé gardé ${API_ACCESS_ALLOWED_TTL_MS / 1000} s, puis recontrôlé`, async () => {
    await checkApiAccessCached("soc-a");
    vi.advanceTimersByTime(API_ACCESS_ALLOWED_TTL_MS - 1);
    await checkApiAccessCached("soc-a");
    expect(checkApiAccess).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(2);
    await checkApiAccessCached("soc-a");
    expect(checkApiAccess).toHaveBeenCalledTimes(2);
  });

  it(`refus gardé ${API_ACCESS_DENIED_TTL_MS / 1000} s seulement`, async () => {
    vi.mocked(checkApiAccess).mockResolvedValue(DENIED);
    await checkApiAccessCached("soc-a");
    vi.advanceTimersByTime(API_ACCESS_DENIED_TTL_MS + 1);
    await checkApiAccessCached("soc-a");
    expect(checkApiAccess).toHaveBeenCalledTimes(2);
  });
});

describe("robustesse", () => {
  it("Upstash en panne : contrôle direct, jamais d'accès accordé par défaut", async () => {
    redisState.enabled = true;
    redisState.fail = true;
    vi.mocked(checkApiAccess).mockResolvedValue(DENIED);
    expect(await checkApiAccessCached("soc-a")).toEqual(DENIED);
    expect(checkApiAccess).toHaveBeenCalledTimes(1);
  });

  it("entrée relue mal formée ou d'une autre génération : ignorée", async () => {
    redisState.enabled = true;
    redisState.store.set("papi:access:soc-a", { gen: 0, expiresAt: Date.now() + 60_000, result: { allowed: "oui" } });
    await checkApiAccessCached("soc-a");
    expect(checkApiAccess).toHaveBeenCalledTimes(1);
    redisState.store.set("papi:access:gen", 3);
    redisState.store.set("papi:access:soc-a", { gen: 2, expiresAt: Date.now() + 60_000, result: { allowed: true } });
    await checkApiAccessCached("soc-a");
    expect(checkApiAccess).toHaveBeenCalledTimes(2);
  });

  it("une invalidation pendant le contrôle n'enregistre pas le résultat périmé (mémoire)", async () => {
    redisState.enabled = false;
    vi.mocked(checkApiAccess).mockImplementationOnce(async () => {
      await invalidateApiAccessCache();
      return { allowed: true };
    });
    await checkApiAccessCached("soc-a");
    await checkApiAccessCached("soc-a");
    expect(checkApiAccess).toHaveBeenCalledTimes(2);
  });
});
