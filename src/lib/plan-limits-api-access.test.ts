import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PlanId, SubscriptionStatus } from "@/generated/prisma/client";

vi.mock("@/lib/stripe", () => ({
  getStripe: vi.fn(() => ({ subscriptions: { retrieve: vi.fn() } })),
  PLANS: {
    STARTER: { name: "Starter", maxLots: 20, maxSocieties: 1, maxUsers: 2 },
    PRO: { name: "Pro", maxLots: 50, maxSocieties: 3, maxUsers: 5 },
    ENTERPRISE: { name: "Enterprise", maxLots: -1, maxSocieties: -1, maxUsers: -1 },
  },
  planIdFromPriceId: vi.fn(() => null),
}));
vi.mock("@/lib/plan-limits", async (importOriginal) => await importOriginal());

import { prismaMock } from "@/test/mocks/prisma";
import { checkApiAccess } from "./plan-limits";
import { resetStripeRefreshThrottle as resetStripeRefreshThrottleForTests } from "./plan-limits";
// Relectures Stripe limitées par intervalle (relecture R13) : remises à zéro entre les tests.
beforeEach(() => resetStripeRefreshThrottleForTests());

const SOC = "soc-1";

function subscription(planId: PlanId, status: SubscriptionStatus, overrides: Record<string, unknown> = {}) {
  return {
    id: "sub-1", societyId: SOC, planId, status, stripeCustomerId: null, stripeSubscriptionId: null, stripePriceId: null,
    trialStart: null, trialEnd: null, trialUsed: false, currentPeriodStart: null, currentPeriodEnd: null,
    cancelAt: null, canceledAt: null, createdAt: new Date(), updatedAt: new Date(), ...overrides,
  };
}

beforeEach(() => {
  prismaMock.society.findUnique.mockResolvedValue({ id: SOC, ownerId: null, isDemo: false, proprietaire: null, proprietaireId: null } as never);
  prismaMock.userSociety.findMany.mockResolvedValue([] as never);
  prismaMock.subscription.findMany.mockResolvedValue([] as never);
  // Périmètre de couverture (modèle « un abonnement par propriétaire ») : la société seule, avec sa fiche.
  prismaMock.society.findMany.mockImplementation((async () => {
    const sub = await prismaMock.subscription.findUnique({ where: { societyId: SOC } } as never);
    return [{ id: SOC, name: "SCI", createdAt: new Date(0), proprietaire: null, subscription: sub ?? null }];
  }) as never);
});

describe("checkApiAccess — API publique réservée à l'offre Enterprise", () => {
  it("Enterprise actif : autorisé", async () => {
    prismaMock.subscription.findUnique.mockResolvedValue(subscription("ENTERPRISE", "ACTIVE") as never);
    expect(await checkApiAccess(SOC)).toEqual({ allowed: true });
  });

  it.each(["STARTER", "PRO"] as const)("offre %s active : PLAN_REQUIRED avec message clair", async (plan) => {
    prismaMock.subscription.findUnique.mockResolvedValue(subscription(plan, "ACTIVE") as never);
    expect(await checkApiAccess(SOC)).toEqual({
      allowed: false,
      code: "PLAN_REQUIRED",
      message: expect.stringContaining("réservée à l'offre Enterprise"),
    });
  });

  it("essai gratuit (Starter) : PLAN_REQUIRED", async () => {
    prismaMock.subscription.findUnique.mockResolvedValue(subscription("STARTER", "TRIALING", { trialEnd: new Date(Date.now() + 86_400_000) }) as never);
    expect((await checkApiAccess(SOC)).allowed).toBe(false);
  });

  it.each(["CANCELED", "PAST_DUE", "UNPAID"] as const)("Enterprise %s : SUBSCRIPTION_INACTIVE", async (status) => {
    prismaMock.subscription.findUnique.mockResolvedValue(subscription("ENTERPRISE", status) as never);
    const result = await checkApiAccess(SOC);
    expect(result).toEqual({ allowed: false, code: "SUBSCRIPTION_INACTIVE", message: expect.stringContaining("plus actif") });
  });

  it("aucun abonnement : SUBSCRIPTION_INACTIVE", async () => {
    prismaMock.subscription.findUnique.mockResolvedValue(null as never);
    expect((await checkApiAccess(SOC)).allowed).toBe(false);
  });
});
