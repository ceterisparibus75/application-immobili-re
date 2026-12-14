import { beforeEach, describe, expect, it, vi } from "vitest";

const redisMock = vi.hoisted(() => ({ current: null as null | { eval: ReturnType<typeof vi.fn> } }));
vi.mock("@/lib/rate-limit", () => ({ getRateLimitRedis: () => redisMock.current }));

import { __resetTotpReplayMemory, claimTotpStep } from "./totp-replay";

describe("claimTotpStep (mémoire)", () => {
  beforeEach(() => {
    redisMock.current = null;
    __resetTotpReplayMemory();
  });

  it("accepte un premier code puis refuse le même pas de temps", async () => {
    expect(await claimTotpStep("user-1", 100)).toBe(true);
    expect(await claimTotpStep("user-1", 100)).toBe(false);
  });

  it("refuse un code plus ancien que le dernier accepté", async () => {
    expect(await claimTotpStep("user-1", 101)).toBe(true);
    expect(await claimTotpStep("user-1", 100)).toBe(false);
  });

  it("accepte le code suivant et isole les comptes", async () => {
    expect(await claimTotpStep("user-1", 100)).toBe(true);
    expect(await claimTotpStep("user-1", 101)).toBe(true);
    expect(await claimTotpStep("user-2", 100)).toBe(true);
  });
});

describe("claimTotpStep (Redis)", () => {
  beforeEach(() => {
    __resetTotpReplayMemory();
  });

  it("utilise un script atomique avec la clé du compte", async () => {
    const evalFn = vi.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(0);
    redisMock.current = { eval: evalFn };

    expect(await claimTotpStep("user-1", 55)).toBe(true);
    expect(await claimTotpStep("user-1", 55)).toBe(false);
    expect(evalFn).toHaveBeenCalledWith(expect.stringContaining("step <= last"), ["totp:last-step:user-1"], ["55", "180"]);
  });

  it("n'empêche pas la connexion si Redis est en panne", async () => {
    redisMock.current = { eval: vi.fn().mockRejectedValue(new Error("down")) };
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await claimTotpStep("user-1", 55)).toBe(true);
  });
});
