import { describe, it, expect, vi, beforeEach } from "vitest";
import type { PlanId, Subscription, SubscriptionStatus } from "@/generated/prisma/client";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/stripe", () => ({
  getStripe: vi.fn(() => ({ subscriptions: { retrieve: vi.fn() } })),
  PLANS: {
    STARTER: { name: "Starter", maxLots: 20, maxSocieties: 1, maxUsers: 2 },
    PRO: { name: "Pro", maxLots: 50, maxSocieties: 3, maxUsers: 5 },
    ENTERPRISE: { name: "Enterprise", maxLots: -1, maxSocieties: -1, maxUsers: -1 },
  },
  planIdFromPriceId: vi.fn(() => null),
}));
// Override le mock global du setup pour tester le vrai module
vi.mock("@/lib/plan-limits", async (importOriginal) => {
  return await importOriginal();
});

import { prismaMock } from "@/test/mocks/prisma";
import {
  checkLotLimit,
  getLotQuota,
  checkUserLimit,
  checkSubscriptionActive,
  checkSignatureFeature,
  requiresTwoFactor,
} from "./plan-limits";
import { resetStripeRefreshThrottle as resetStripeRefreshThrottleForTests } from "./plan-limits";
// Relectures Stripe limitées par intervalle (relecture R13) : remises à zéro entre les tests.
beforeEach(() => resetStripeRefreshThrottleForTests());

const SOCIETY_ID = "clh3x2z4k0000qh8g7z1y2v3t";
const USER_ID = "clh3x2z4k0001qh8g7z1y2v3u";

function makeSubscription(overrides: Partial<Subscription> = {}): Subscription {
  return {
    id: "sub-1",
    societyId: SOCIETY_ID,
    planId: "STARTER" as PlanId,
    status: "ACTIVE" as SubscriptionStatus,
    stripeCustomerId: null,
    stripeSubscriptionId: null,
    stripePriceId: null,
    trialStart: null,
    trialEnd: null,
    trialUsed: false,
    currentPeriodStart: null,
    currentPeriodEnd: null,
    cancelAt: null,
    canceledAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

describe("checkLotLimit", () => {
  beforeEach(() => {
    prismaMock.subscription.findUnique.mockResolvedValue(makeSubscription());
    prismaMock.userSociety.findMany.mockResolvedValue([] as never);
  });

  it("autorise si sous la limite (plan STARTER, 19 lots)", async () => {
    prismaMock.lot.count.mockResolvedValue(19);
    const result = await checkLotLimit(SOCIETY_ID);
    expect(result.allowed).toBe(true);
  });

  it("refuse si à la limite (plan STARTER, 20 lots)", async () => {
    prismaMock.lot.count.mockResolvedValue(20);
    const result = await checkLotLimit(SOCIETY_ID);
    expect(result.allowed).toBe(false);
    expect(result.message).toMatch(/20 lots/);
    expect(result.message).toMatch(/Starter/);
  });

  it("autorise toujours si plan ENTERPRISE (illimité)", async () => {
    prismaMock.subscription.findUnique.mockResolvedValue(makeSubscription({ planId: "ENTERPRISE" }));
    prismaMock.lot.count.mockResolvedValue(9999);
    const result = await checkLotLimit(SOCIETY_ID);
    expect(result.allowed).toBe(true);
  });
});

describe("checkUserLimit", () => {
  beforeEach(() => {
    prismaMock.subscription.findUnique.mockResolvedValue(makeSubscription());
    prismaMock.userSociety.findMany.mockResolvedValue([] as never);
  });

  it("autorise si sous la limite (plan STARTER, 1 utilisateur)", async () => {
    prismaMock.userSociety.count.mockResolvedValue(1);
    const result = await checkUserLimit(SOCIETY_ID);
    expect(result.allowed).toBe(true);
  });

  it("refuse si à la limite (plan STARTER, 2 utilisateurs)", async () => {
    prismaMock.userSociety.count.mockResolvedValue(2);
    const result = await checkUserLimit(SOCIETY_ID);
    expect(result.allowed).toBe(false);
    expect(result.message).toMatch(/2 utilisateurs/);
  });

  it("autorise toujours si ENTERPRISE", async () => {
    prismaMock.subscription.findUnique.mockResolvedValue(makeSubscription({ planId: "ENTERPRISE" }));
    prismaMock.userSociety.count.mockResolvedValue(100);
    const result = await checkUserLimit(SOCIETY_ID);
    expect(result.allowed).toBe(true);
  });
});

describe("checkSubscriptionActive", () => {
  beforeEach(() => {
    prismaMock.userSociety.findMany.mockResolvedValue([] as never);
  });

  it("retourne active=false si aucun abonnement", async () => {
    prismaMock.subscription.findUnique.mockResolvedValue(null);
    const result = await checkSubscriptionActive(SOCIETY_ID);
    expect(result.active).toBe(false);
    expect(result.status).toBe("NONE");
  });

  it("retourne active=true si statut ACTIVE", async () => {
    prismaMock.subscription.findUnique.mockResolvedValue(makeSubscription({ status: "ACTIVE" }));
    const result = await checkSubscriptionActive(SOCIETY_ID);
    expect(result.active).toBe(true);
    expect(result.status).toBe("ACTIVE");
  });

  it("retourne active=true si TRIALING non expiré", async () => {
    const trialEnd = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000); // +7 jours
    prismaMock.subscription.findUnique.mockResolvedValue(
      makeSubscription({ status: "TRIALING", trialEnd })
    );
    const result = await checkSubscriptionActive(SOCIETY_ID);
    expect(result.active).toBe(true);
    expect(result.status).toBe("TRIALING");
    expect(result.daysLeft).toBeGreaterThan(0);
  });

  it("expire le trial si trialEnd dépassé", async () => {
    const trialEnd = new Date(Date.now() - 1000); // passé
    prismaMock.subscription.findUnique.mockResolvedValue(
      makeSubscription({ status: "TRIALING", trialEnd })
    );
    prismaMock.subscription.update.mockResolvedValue(makeSubscription({ status: "CANCELED", trialEnd }));
    // aucun abonnement en cours pour le propriétaire
    prismaMock.userSociety.findMany.mockResolvedValue([]);

    const result = await checkSubscriptionActive(SOCIETY_ID);
    expect(result.active).toBe(false);
    expect(result.status).toBe("TRIAL_EXPIRED");
  });

  it("retourne active=false et message PAST_DUE", async () => {
    prismaMock.subscription.findUnique.mockResolvedValue(makeSubscription({ status: "PAST_DUE" }));
    prismaMock.userSociety.findMany.mockResolvedValue([]);
    const result = await checkSubscriptionActive(SOCIETY_ID);
    expect(result.active).toBe(false);
    expect(result.message).toMatch(/paiement a échoué/);
  });

  it("retourne active=false et message générique pour CANCELED", async () => {
    prismaMock.subscription.findUnique.mockResolvedValue(makeSubscription({ status: "CANCELED" }));
    prismaMock.userSociety.findMany.mockResolvedValue([]);
    const result = await checkSubscriptionActive(SOCIETY_ID);
    expect(result.active).toBe(false);
    expect(result.message).toMatch(/n'est plus actif/);
  });
});

describe("checkSignatureFeature", () => {
  it("refuse si plan STARTER", async () => {
    prismaMock.subscription.findUnique.mockResolvedValue(makeSubscription({ planId: "STARTER" }));
    const result = await checkSignatureFeature(SOCIETY_ID);
    expect(result.allowed).toBe(false);
    expect(result.message).toMatch(/Enterprise/);
  });

  it("autorise si plan ENTERPRISE", async () => {
    prismaMock.subscription.findUnique.mockResolvedValue(makeSubscription({ planId: "ENTERPRISE" }));
    const result = await checkSignatureFeature(SOCIETY_ID);
    expect(result.allowed).toBe(true);
  });
});

describe("requiresTwoFactor", () => {
  it.each([[], [{ role: "LECTEUR" }]])("impose le second facteur au propriétaire même sans rôle admin %#", async (...roles) => {
    prismaMock.userSociety.findMany.mockResolvedValue(roles as never);
    prismaMock.society.findFirst.mockResolvedValueOnce({ id: "owned" } as never);
    expect(await requiresTwoFactor(USER_ID)).toBe(true);
    expect(prismaMock.society.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { OR: [{ ownerId: USER_ID }, { proprietaire: { userId: USER_ID } }] },
    }));
  });
  it("retourne false si aucun membership ENTERPRISE actif", async () => {
    prismaMock.userSociety.findMany.mockResolvedValue([
      {
        userId: USER_ID,
        societyId: SOCIETY_ID,
        role: "GESTIONNAIRE",
        society: {
          subscription: { planId: "STARTER", status: "ACTIVE" },
        },
      },
    ] as never);
    const result = await requiresTwoFactor(USER_ID);
    expect(result).toBe(false);
  });

  it("retourne true si un membership a plan ENTERPRISE ACTIVE", async () => {
    prismaMock.userSociety.findMany.mockResolvedValue([
      {
        userId: USER_ID,
        societyId: SOCIETY_ID,
        role: "ADMIN_SOCIETE",
        society: {
          subscription: { planId: "ENTERPRISE", status: "ACTIVE" },
        },
      },
    ] as never);
    const result = await requiresTwoFactor(USER_ID);
    expect(result).toBe(true);
  });

  it("retourne true si plan ENTERPRISE TRIALING", async () => {
    prismaMock.userSociety.findMany.mockResolvedValue([
      {
        userId: USER_ID,
        societyId: SOCIETY_ID,
        role: "ADMIN_SOCIETE",
        society: {
          subscription: { planId: "ENTERPRISE", status: "TRIALING" },
        },
      },
    ] as never);
    const result = await requiresTwoFactor(USER_ID);
    expect(result).toBe(true);
  });

  it("retourne false si ENTERPRISE ACTIVE mais rôle COMPTABLE (l'obligation 2FA ne vise que ADMIN/SUPER_ADMIN)", async () => {
    prismaMock.userSociety.findMany.mockResolvedValue([
      {
        userId: USER_ID,
        societyId: SOCIETY_ID,
        role: "COMPTABLE",
        society: {
          subscription: { planId: "ENTERPRISE", status: "ACTIVE" },
        },
      },
    ] as never);
    const result = await requiresTwoFactor(USER_ID);
    expect(result).toBe(false);
  });

  it("retourne true si l'user est COMPTABLE sur une société ENTERPRISE ET ADMIN_SOCIETE sur une autre ENTERPRISE", async () => {
    prismaMock.userSociety.findMany.mockResolvedValue([
      {
        userId: USER_ID,
        societyId: SOCIETY_ID,
        role: "COMPTABLE",
        society: { subscription: { planId: "ENTERPRISE", status: "ACTIVE" } },
      },
      {
        userId: USER_ID,
        societyId: "society-2",
        role: "ADMIN_SOCIETE",
        society: { subscription: { planId: "ENTERPRISE", status: "ACTIVE" } },
      },
    ] as never);
    const result = await requiresTwoFactor(USER_ID);
    expect(result).toBe(true);
  });
});

// ── checkSocietyLimit ─────────────────────────────────────────────

// ── couverture par le propriétaire (via checkSubscriptionActive) ─

// ── Branches Stripe non couvertes (checkSubscriptionActive) ────────

// ── OVER_LIMIT pluriel et planId inconnu ──────────────────────────

// ── requiresTwoFactor — statut null ──────────────────────────────

describe("requiresTwoFactor — statut null → B38 arm1 L305", () => {
  it("admin obligatoire même si subscription.status est null → B38 arm1 (?? '')", async () => {
    prismaMock.userSociety.findMany.mockResolvedValue([
      {
        userId: USER_ID,
        societyId: SOCIETY_ID,
        role: "ADMIN_SOCIETE",
        society: {
          subscription: { planId: "ENTERPRISE", status: null },
        },
      },
    ] as never);
    const result = await requiresTwoFactor(USER_ID);
    expect(result).toBe(true);
  });
});

// ── getSocietyPlan — Stripe sync branches manquantes ─────────────

describe("getLotQuota — places restantes (A86)", () => {
  beforeEach(() => {
    prismaMock.subscription.findUnique.mockResolvedValue(makeSubscription());
    prismaMock.userSociety.findMany.mockResolvedValue([] as never);
  });

  it("Starter, 19 lots existants : 1 place restante sur 20", async () => {
    prismaMock.lot.count.mockResolvedValue(19);
    expect(await getLotQuota(SOCIETY_ID)).toEqual({ limited: true, maxLots: 20, planName: "Starter", used: 19, remaining: 1 });
  });

  it("au-delà du plafond : 0 place, jamais négatif", async () => {
    prismaMock.lot.count.mockResolvedValue(22);
    expect(await getLotQuota(SOCIETY_ID)).toMatchObject({ remaining: 0, used: 22 });
  });

  it("plan illimité : aucun plafond", async () => {
    prismaMock.subscription.findUnique.mockResolvedValue(makeSubscription({ planId: "ENTERPRISE" }));
    expect(await getLotQuota(SOCIETY_ID)).toEqual({ limited: false });
  });
});

// ─── Société de démonstration (audit A264, 17/12/2026) ──────────────────────

describe("société de démonstration", () => {
  function markDemo(isDemo: boolean) {
    prismaMock.society.findFirst.mockImplementation((async (args: { where?: { isDemo?: boolean } }) =>
      isDemo && args?.where?.isDemo === true ? { id: SOCIETY_ID } : null) as never);
  }

  it("abonnement : active sans abonnement ni essai (statut DEMO)", async () => {
    markDemo(true);
    prismaMock.subscription.findUnique.mockResolvedValue(null);
    expect(await checkSubscriptionActive(SOCIETY_ID)).toEqual({ active: true, status: "DEMO" });
  });

  it("lots : plafond propre de 10 lots, hors offre", async () => {
    markDemo(true);
    prismaMock.lot.count.mockResolvedValue(10 as never);
    const quota = await getLotQuota(SOCIETY_ID);
    expect(quota).toMatchObject({ limited: true, maxLots: 10, planName: "Démonstration", remaining: 0 });
    expect((await checkLotLimit(SOCIETY_ID)).allowed).toBe(false);
  });

  it("utilisateurs : aucune invitation dans la société de démonstration", async () => {
    markDemo(true);
    const result = await checkUserLimit(SOCIETY_ID);
    expect(result.allowed).toBe(false);
    expect(result.message).toMatch(/démonstration/);
  });

});
