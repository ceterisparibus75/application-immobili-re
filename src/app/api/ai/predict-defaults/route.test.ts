// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";
import type { TenantPaymentProfile } from "@/lib/ai-prediction";

const mocks = vi.hoisted(() => ({
  context: vi.fn(),
  aiQuotaResponse: vi.fn(),
  collect: vi.fn(),
  predict: vi.fn(),
  env: { ANTHROPIC_API_KEY: "test-key" as string | undefined },
}));
vi.mock("@/lib/api-society", () => ({ requireActiveSocietyRouteContext: mocks.context }));
vi.mock("@/lib/ai-quota", () => ({ aiQuotaResponse: mocks.aiQuotaResponse }));
vi.mock("@/lib/env", () => ({ env: mocks.env }));
vi.mock("@/lib/ai-prediction", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ai-prediction")>()),
  collectTenantPaymentData: mocks.collect,
  predictWithAI: mocks.predict,
}));

import { GET } from "./route";
import { calculateRiskScore } from "@/lib/ai-prediction";

function profile(i: number, currentDebt: number): TenantPaymentProfile {
  return {
    tenantId: `t-${i}`,
    tenantName: `Locataire ${i}`,
    leaseIds: [`l-${i}`],
    lotLabel: `Lot ${i}`,
    monthlyRent: 500,
    paymentHistory: [],
    currentDebt,
    leaseStartDate: "2024-01-01",
    latePaymentCount: 0,
    avgDaysLate: 0,
  };
}

describe("GET /api/ai/predict-defaults", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.env.ANTHROPIC_API_KEY = "test-key";
    mocks.context.mockResolvedValue({ societyId: "soc-1", userId: "u-1" });
    mocks.aiQuotaResponse.mockResolvedValue(null);
  });

  it("ne décompte aucune opération IA quand il n'y a aucun profil (aucun appel au modèle)", async () => {
    mocks.collect.mockResolvedValue([]);
    const res = await GET();
    expect(res.status).toBe(200);
    expect(mocks.aiQuotaResponse).not.toHaveBeenCalled();
    expect(mocks.predict).not.toHaveBeenCalled();
    const body = await res.json();
    expect(body).toMatchObject({ totalTenants: 0, aiAnalyzedCount: 0, totalExposure: 0 });
  });

  it("décompte une opération quand le modèle est appelé et rend des indicateurs cohérents avec les profils évalués", async () => {
    const profiles = [profile(1, 100.1), profile(2, 200.2), profile(3, 0)];
    mocks.collect.mockResolvedValue(profiles);
    mocks.predict.mockResolvedValue([
      { ...calculateRiskScore(profiles[0]), source: "ia" },
      { ...calculateRiskScore(profiles[1]), source: "ia" },
      calculateRiskScore(profiles[2]),
    ]);
    const res = await GET();
    expect(mocks.aiQuotaResponse).toHaveBeenCalledTimes(1);
    const body = await res.json();
    expect(body).toMatchObject({ totalTenants: 3, aiAnalyzedCount: 2, ruleBasedCount: 1, aiProfileLimit: 20, totalExposure: 300.3 });
  });

  it("sans clé IA : calcul par règles, aucun décompte", async () => {
    mocks.env.ANTHROPIC_API_KEY = undefined;
    mocks.collect.mockResolvedValue([profile(1, 50)]);
    const res = await GET();
    expect(mocks.aiQuotaResponse).not.toHaveBeenCalled();
    const body = await res.json();
    expect(body).toMatchObject({ totalTenants: 1, aiAnalyzedCount: 0, ruleBasedCount: 1, totalExposure: 50 });
  });

  it("quota atteint : 429 sans appel au modèle", async () => {
    mocks.collect.mockResolvedValue([profile(1, 50)]);
    mocks.aiQuotaResponse.mockResolvedValue(NextResponse.json({ error: "Quota" }, { status: 429 }));
    const res = await GET();
    expect(res.status).toBe(429);
    expect(mocks.predict).not.toHaveBeenCalled();
  });
});
