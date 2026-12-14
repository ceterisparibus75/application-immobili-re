// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  tier: vi.fn(),
  redis: null as null | { incrby: ReturnType<typeof vi.fn>; expire: ReturnType<typeof vi.fn>; decrby: ReturnType<typeof vi.fn> },
}));
vi.mock("@/lib/plan-limits", () => ({ getSocietyUsageTier: mocks.tier }));
vi.mock("@/lib/rate-limit", () => ({ getRateLimitRedis: () => mocks.redis }));
vi.mock("@/lib/stripe", () => ({
  PLANS: { STARTER: { name: "Starter" }, PRO: { name: "Pro" }, ENTERPRISE: { name: "Enterprise" } },
}));

import { __resetSocietyQuotaMemory, consumeSocietyQuota, currentDayKey, currentMonthKey } from "./society-quota";
import { AI_MONTHLY_LIMITS, aiQuotaResponse, assertAiQuota, consumeAiQuota } from "./ai-quota";
import { EMAIL_DAILY_LIMITS, consumeEmailQuota, emailQuotaResponse } from "./email-quota";

beforeEach(() => {
  __resetSocietyQuotaMemory();
  mocks.redis = null;
  mocks.tier.mockReset();
  mocks.tier.mockResolvedValue({ exempt: false, planId: "STARTER", trial: false });
});

describe("consumeSocietyQuota (mémoire)", () => {
  const limits = { trial: 2, STARTER: 3, PRO: 5, ENTERPRISE: 10 };
  const params = { prefix: "t", societyId: "soc-1", period: "2026-12", ttlSeconds: 60, limits };

  it("autorise jusqu'au plafond du plan puis refuse sans consommer", async () => {
    for (let i = 1; i <= 3; i++) expect((await consumeSocietyQuota(params)).allowed).toBe(true);
    const refused = await consumeSocietyQuota(params);
    expect(refused).toMatchObject({ allowed: false, used: 3, limit: 3 });
    // Un lot de 1 reste refusé, l'autre société n'est pas touchée
    expect((await consumeSocietyQuota(params)).allowed).toBe(false);
    expect((await consumeSocietyQuota({ ...params, societyId: "soc-2" })).allowed).toBe(true);
  });

  it("refuse un lot qui dépasserait le plafond, sans le décompter", async () => {
    expect((await consumeSocietyQuota({ ...params, units: 2 })).allowed).toBe(true);
    expect((await consumeSocietyQuota({ ...params, units: 2 })).allowed).toBe(false);
    expect((await consumeSocietyQuota({ ...params, units: 1 })).allowed).toBe(true);
  });

  it("applique le plafond d'essai, plus bas", async () => {
    mocks.tier.mockResolvedValue({ exempt: false, planId: "PRO", trial: true });
    await consumeSocietyQuota(params);
    await consumeSocietyQuota(params);
    expect((await consumeSocietyQuota(params)).allowed).toBe(false);
  });

  it("n'applique aucun plafond au groupe exempté", async () => {
    mocks.tier.mockResolvedValue({ exempt: true, planId: "ENTERPRISE", trial: false });
    for (let i = 0; i < 20; i++) expect((await consumeSocietyQuota(params)).allowed).toBe(true);
  });

  it("niveau introuvable : plafond d'essai par prudence", async () => {
    mocks.tier.mockRejectedValue(new Error("db"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    await consumeSocietyQuota(params);
    await consumeSocietyQuota(params);
    expect((await consumeSocietyQuota(params)).allowed).toBe(false);
  });

  it("change de période (nouveau mois, nouveau jour)", async () => {
    expect(currentMonthKey(new Date("2026-12-31T23:00:00Z"))).toBe("2026-12");
    expect(currentDayKey(new Date("2026-12-31T23:00:00Z"))).toBe("2026-12-31");
  });
});

describe("consumeSocietyQuota (Redis)", () => {
  it("incrémente atomiquement, fixe l'expiration et annule l'incrément refusé", async () => {
    const incrby = vi.fn().mockResolvedValueOnce(3).mockResolvedValueOnce(4);
    mocks.redis = { incrby, expire: vi.fn().mockResolvedValue(1), decrby: vi.fn().mockResolvedValue(3) };
    const params = { prefix: "quota:ai", societyId: "soc-1", period: "2026-12", ttlSeconds: 99, limits: AI_MONTHLY_LIMITS };
    mocks.tier.mockResolvedValue({ exempt: false, planId: "STARTER", trial: true });

    expect((await consumeSocietyQuota(params)).allowed).toBe(true);
    expect(incrby).toHaveBeenCalledWith("quota:ai:soc-1:2026-12", 1);
    expect(mocks.redis.expire).toHaveBeenCalledWith("quota:ai:soc-1:2026-12", 99);

    // Essai = 30 : simuler un compteur déjà plein
    incrby.mockResolvedValueOnce(31);
    expect((await consumeSocietyQuota(params)).allowed).toBe(true); // 4e appel → 4
    expect((await consumeSocietyQuota(params)).allowed).toBe(false); // 31 > 30
    expect(mocks.redis.decrby).toHaveBeenCalledWith("quota:ai:soc-1:2026-12", 1);
  });

  it("panne Redis : l'appel est autorisé (journalisé)", async () => {
    mocks.redis = { incrby: vi.fn().mockRejectedValue(new Error("down")), expire: vi.fn(), decrby: vi.fn() };
    vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await consumeSocietyQuota({ prefix: "p", societyId: "s", period: "x", ttlSeconds: 1, limits: AI_MONTHLY_LIMITS });
    expect(result.allowed).toBe(true);
  });
});

describe("quota IA", () => {
  it("renvoie un message en français au-delà du quota mensuel (essai)", async () => {
    mocks.tier.mockResolvedValue({ exempt: false, planId: "STARTER", trial: true });
    for (let i = 0; i < AI_MONTHLY_LIMITS.trial; i++) expect(await consumeAiQuota("soc-ia")).toBeNull();
    const message = await consumeAiQuota("soc-ia");
    expect(message).toMatch(/Quota mensuel/);
    expect(message).toMatch(/période d'essai/);
    await expect(assertAiQuota("soc-ia")).rejects.toThrow(/Quota mensuel/);
    const response = await aiQuotaResponse("soc-ia");
    expect(response?.status).toBe(429);
    expect(await response?.json()).toMatchObject({ code: "AI_QUOTA_EXCEEDED" });
  });

  it("plafonds croissants avec le plan, essai le plus bas", () => {
    expect(AI_MONTHLY_LIMITS.trial).toBeLessThan(AI_MONTHLY_LIMITS.STARTER);
    expect(AI_MONTHLY_LIMITS.STARTER).toBeLessThan(AI_MONTHLY_LIMITS.PRO);
    expect(AI_MONTHLY_LIMITS.PRO).toBeLessThan(AI_MONTHLY_LIMITS.ENTERPRISE);
  });
});

describe("plafond de courriels", () => {
  it("réserve un envoi groupé en entier ou le refuse", async () => {
    mocks.tier.mockResolvedValue({ exempt: false, planId: "STARTER", trial: true });
    expect(await consumeEmailQuota("soc-mail", EMAIL_DAILY_LIMITS.trial - 1)).toBeNull();
    expect(await consumeEmailQuota("soc-mail", 2)).toMatch(/Plafond quotidien/);
    expect(await consumeEmailQuota("soc-mail", 1)).toBeNull();
    const response = await emailQuotaResponse("soc-mail");
    expect(response?.status).toBe(429);
    expect(await consumeEmailQuota("soc-mail", 0)).toBeNull();
  });

  it("plafond d'essai plus bas que les plans payants", () => {
    expect(EMAIL_DAILY_LIMITS.trial).toBeLessThan(EMAIL_DAILY_LIMITS.STARTER);
  });
});
