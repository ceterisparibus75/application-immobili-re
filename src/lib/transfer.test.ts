import { describe, it, vi, expect, afterEach } from "vitest";
import { transferLimits, transferRevision, uploadGrant, transferEnabled } from "./transfer";
import { isPublicRoute } from "./public-routes";
const m = vi.hoisted(() => ({ tier: vi.fn(), info: vi.fn(), grant: vi.fn() }));
vi.mock("./dataroom-entitlements", () => ({ dataroomTier: m.tier }));
vi.mock("@/lib/env", () => ({
  env: { NEXT_PUBLIC_SUPABASE_URL: "https://demo.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "test" },
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ storage: { from: () => ({ info: m.info, createSignedUploadUrl: m.grant }) } }),
}));
afterEach(() => vi.unstubAllEnvs());
describe("Transferts", () => {
  it.each([
    ["PRO", 2, 7],
    ["BUSINESS", 10, 14],
    ["ENTERPRISE", 25, 30],
  ] as const)("plafonds %s", async (tier, gb, maxDays) => {
    m.tier.mockResolvedValue(tier);
    vi.stubEnv("TRANSFERS_CAP_GB", "25");
    expect(await transferLimits("s")).toEqual({ maxBytes: gb * 1e9, maxDays });
    vi.stubEnv("TRANSFERS_CAP_GB", "malformed");
    expect((await transferLimits("s")).maxBytes).toBe(2e9);
  });
  it("réserve la gestion aux membres connectés", () => {
    expect(isPublicRoute("/transferts")).toBe(false);
    expect(isPublicRoute("/transfer/test")).toBe(false);
    expect(isPublicRoute("/transfer/" + "a".repeat(64))).toBe(true);
  });
  it("n'autorise pas de dépôt sans activation ni le remplacement d'une pièce", async () => {
    vi.stubEnv("TRANSFERS_ENABLED", "false");
    expect(transferEnabled()).toBe(false);
    await expect(uploadGrant("a")).rejects.toThrow();
    vi.stubEnv("TRANSFERS_ENABLED", "true");
    m.grant.mockResolvedValue({ data: { token: "signed" } });
    expect(await uploadGrant("a")).toMatchObject({
      endpoint: "https://demo.storage.supabase.co/storage/v1/upload/resumable/sign",
      token: "signed",
    });
    expect(m.grant).toHaveBeenCalledWith("a", { upsert: false });
  });
  it("détecte le remplacement et le changement de taille", async () => {
    m.info.mockResolvedValue({ data: { id: "a", size: 5, version: "1" } });
    const first = await transferRevision("bucket", "a", BigInt(5));
    m.info.mockResolvedValue({ data: { id: "a", size: 5, version: "2" } });
    expect(await transferRevision("bucket", "a", BigInt(5))).not.toBe(first);
    await expect(transferRevision("bucket", "a", BigInt(7))).rejects.toThrow();
  });
});
