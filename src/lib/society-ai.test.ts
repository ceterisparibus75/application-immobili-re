import { beforeEach, describe, expect, it, vi } from "vitest";

// Le réglage réel est testé ici (le setup global le simule « activé »).
vi.unmock("@/lib/society-ai");

const quota = vi.hoisted(() => ({ consume: vi.fn() }));
vi.mock("@/lib/society-quota", () => ({
  consumeSocietyQuota: quota.consume,
  currentMonthKey: () => "2026-12",
}));

import { prismaMock } from "@/test/mocks/prisma";
import { aiQuotaResponse, consumeAiQuota } from "./ai-quota";
import { AI_DISABLED_MESSAGE } from "./society-ai";

describe("interrupteur IA par société (décision du 20/12/2026)", () => {
  beforeEach(() => {
    quota.consume.mockReset().mockResolvedValue({ allowed: true });
  });

  it("IA activée : quota consommé normalement", async () => {
    prismaMock.society.findUnique.mockResolvedValue({ aiEnabled: true } as never);
    expect(await consumeAiQuota("s1")).toBeNull();
    expect(quota.consume).toHaveBeenCalled();
  });

  it("IA désactivée : refus sans décompter d'opération", async () => {
    prismaMock.society.findUnique.mockResolvedValue({ aiEnabled: false } as never);
    expect(await consumeAiQuota("s1")).toBe(AI_DISABLED_MESSAGE);
    expect(quota.consume).not.toHaveBeenCalled();
  });

  it("société inconnue : refus", async () => {
    prismaMock.society.findUnique.mockResolvedValue(null);
    expect(await consumeAiQuota("inconnue")).toBe(AI_DISABLED_MESSAGE);
  });

  it("route API : 403 AI_DISABLED (et non 429 de quota)", async () => {
    prismaMock.society.findUnique.mockResolvedValue({ aiEnabled: false } as never);
    const res = await aiQuotaResponse("s1");
    expect(res?.status).toBe(403);
    expect(await res?.json()).toEqual({ error: AI_DISABLED_MESSAGE, code: "AI_DISABLED" });
  });
});
