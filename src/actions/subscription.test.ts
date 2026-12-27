import { describe, it, expect, vi } from "vitest"
import { mockAuthSession, mockUnauthenticated } from "@/test/helpers"
import {
  getSubscription,
  openBillingPortal,
  cancelCurrentSubscription,
  forceSyncSubscription,
  syncAllAdminSubscriptions,
  changeSubscriptionPlan,
} from "@/actions/subscription"
import { UserRole } from "@/generated/prisma/client"
import { prismaMock } from "@/test/mocks/prisma"

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }))
vi.mock("@/lib/stripe", () => ({
  getStripe: vi.fn(() => ({
    checkout: { sessions: { create: vi.fn().mockResolvedValue({ url: "https://checkout.stripe.com/test" }) } },
    billingPortal: { sessions: { create: vi.fn().mockResolvedValue({ url: "https://billing.stripe.com/test" }) } },
    subscriptions: {
      retrieve: vi.fn().mockResolvedValue({ status: "active", items: { data: [{ price: { id: "price_starter_m" } }] }, customer: "cus_test", cancel_at: null, trial_end: null }),
      update: vi.fn().mockResolvedValue({}),
    },
  })),
  createCheckoutSession: vi.fn().mockResolvedValue("https://checkout.stripe.com/test"),
  createCustomerPortalSession: vi.fn().mockResolvedValue("https://billing.stripe.com/portal"),
  PLANS: {
    STARTER: { name: "Starter", maxLots: 20, maxSocieties: 1, maxUsers: 2, features: ["Gestion de patrimoine"] },
    PRO: { name: "Pro", maxLots: 50, maxSocieties: 3, maxUsers: 5, features: ["Tout Starter +"] },
    ENTERPRISE: { name: "Enterprise", maxLots: Infinity, maxSocieties: Infinity, maxUsers: Infinity, features: ["Tout Pro +"] },
  },
  PRICE_IDS: { STARTER: { monthly: "price_starter_m", yearly: "price_starter_y" }, PRO: { monthly: "price_pro_m", yearly: "price_pro_y" }, ENTERPRISE: { monthly: "", yearly: "" } },
  planIdFromPriceId: vi.fn((priceId: string) => {
    if (priceId.includes("starter")) return "STARTER"
    if (priceId.includes("pro")) return "PRO"
    return null
  }),
}))

const buildSubscription = (overrides = {}) => ({
  id: "sub-1",
  societyId: "society-1",
  planId: "STARTER",
  status: "ACTIVE",
  stripeCustomerId: "cus_test",
  stripeSubscriptionId: "sub_stripe_1",
  stripePriceId: "price_starter_m",
  trialEnd: null,
  currentPeriodEnd: new Date("2026-12-31"),
  cancelAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  ...overrides,
})

describe("getSubscription", () => {
  it("erreur si non authentifié", async () => {
    mockUnauthenticated()
    const r = await getSubscription("society-1")
    expect(r.success).toBe(false)
    expect(r.error).toContain("authentif")
  })

  it("retourne les données avec rôle LECTURE", async () => {
    mockAuthSession(UserRole.LECTURE)
    prismaMock.subscription.findUnique.mockResolvedValue(buildSubscription() as never)
    prismaMock.subscription.update.mockResolvedValue(buildSubscription() as never)
    const r = await getSubscription("society-1")
    expect(r.success).toBe(true)
    expect(r.data).toBeDefined()
    expect(r.data?.planId).toBe("STARTER")
    expect(r.data?.status).toBe("ACTIVE")
  })

  it("retourne ForbiddenError si l'utilisateur n'a pas accès à la société (ligne 167)", async () => {
    mockAuthSession(UserRole.LECTURE)
    prismaMock.society.findUnique.mockResolvedValue(null as never)
    prismaMock.userSociety.findUnique.mockResolvedValue(null as never)
    const r = await getSubscription("society-1")
    expect(r.success).toBe(false)
    expect(r.error).toBeTruthy()
  })
})

describe("openBillingPortal", () => {
  it("erreur si non authentifié", async () => {
    mockUnauthenticated()
    const r = await openBillingPortal("society-1")
    expect(r.success).toBe(false)
    expect(r.error).toContain("authentif")
  })

  it("erreur si rôle GESTIONNAIRE (requiert ADMIN)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    const r = await openBillingPortal("society-1")
    expect(r.success).toBe(false)
  })

  it("erreur si pas d'abonnement Stripe", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE)
    prismaMock.subscription.findUnique.mockResolvedValue(null as never)
    const r = await openBillingPortal("society-1")
    expect(r.success).toBe(false)
    expect(r.error).toContain("abonnement")
  })
})

describe("cancelCurrentSubscription", () => {
  it("erreur si non authentifié", async () => {
    mockUnauthenticated()
    const r = await cancelCurrentSubscription("society-1")
    expect(r.success).toBe(false)
    expect(r.error).toContain("authentif")
  })

  it("erreur si rôle COMPTABLE", async () => {
    mockAuthSession(UserRole.COMPTABLE)
    const r = await cancelCurrentSubscription("society-1")
    expect(r.success).toBe(false)
  })

  it("erreur si pas d'abonnement Stripe", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE)
    prismaMock.subscription.findUnique.mockResolvedValue(null as never)
    const r = await cancelCurrentSubscription("society-1")
    expect(r.success).toBe(false)
    expect(r.error).toContain("abonnement")
  })

  it("erreur si pas de stripeSubscriptionId", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE)
    prismaMock.subscription.findUnique.mockResolvedValue(buildSubscription({ stripeSubscriptionId: null }) as never)
    const r = await cancelCurrentSubscription("society-1")
    expect(r.success).toBe(false)
    expect(r.error).toContain("abonnement")
  })

  it("annule l'abonnement avec succès", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE)
    prismaMock.subscription.findUnique.mockResolvedValue(buildSubscription() as never)
    const r = await cancelCurrentSubscription("society-1")
    expect(r.success).toBe(true)
  })

  it("écrit tout de suite la résiliation programmée renvoyée par Stripe, sous condition (relecture R15, M3)", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE)
    prismaMock.subscription.findUnique.mockResolvedValue(buildSubscription() as never)
    prismaMock.subscription.updateMany.mockResolvedValue({ count: 1 } as never)
    const { getStripe } = await import("@/lib/stripe")
    const update = vi.fn().mockResolvedValue({
      status: "active",
      cancel_at: null,
      cancel_at_period_end: true,
      items: { data: [{ price: { id: "price_starter_m" }, current_period_end: 1_900_000_000 }] },
    })
    vi.mocked(getStripe).mockReturnValueOnce({ subscriptions: { update } } as never)

    expect((await cancelCurrentSubscription("society-1")).success).toBe(true)
    expect(update).toHaveBeenCalledWith("sub_stripe_1", { cancel_at_period_end: true })
    expect(prismaMock.subscription.updateMany).toHaveBeenCalledWith({
      where: { id: "sub-1", stripeSubscriptionId: "sub_stripe_1", status: { not: "CANCELED" } },
      data: expect.objectContaining({ status: "ACTIVE", cancelAt: new Date(1_900_000_000_000) }),
    })
  })
})

describe("openBillingPortal", () => {
  it("ouvre le portail de facturation avec succès", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE)
    prismaMock.subscription.findUnique.mockResolvedValue(buildSubscription() as never)
    const r = await openBillingPortal("society-1")
    expect(r.success).toBe(true)
    expect(r.data?.url).toContain("billing.stripe.com")
  })
})

describe("forceSyncSubscription", () => {
  it("erreur si non authentifié", async () => {
    mockUnauthenticated()
    const r = await forceSyncSubscription("society-1")
    expect(r.success).toBe(false)
  })

  it("erreur si aucun abonnement", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE)
    prismaMock.subscription.findUnique.mockResolvedValue(null as never)
    const r = await forceSyncSubscription("society-1")
    expect(r.success).toBe(false)
    expect(r.error).toContain("Aucun abonnement")
  })

  it("erreur si pas de stripeSubscriptionId", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE)
    prismaMock.subscription.findUnique.mockResolvedValue(buildSubscription({ stripeSubscriptionId: null }) as never)
    const r = await forceSyncSubscription("society-1")
    expect(r.success).toBe(false)
    expect(r.error).toContain("Stripe")
  })

  it("synchronise l'abonnement Stripe avec succès", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE)
    prismaMock.subscription.findUnique.mockResolvedValue(buildSubscription() as never)
    prismaMock.subscription.updateMany.mockResolvedValue({ count: 1 } as never)
    const r = await forceSyncSubscription("society-1")
    expect(r.success).toBe(true)
    expect(r.data?.status).toBe("ACTIVE")
    expect(r.data?.planId).toBe("STARTER")
    // Seconde relecture adverse (point 4) : écriture conditionnelle à l'abonnement relu.
    expect(prismaMock.subscription.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ stripeSubscriptionId: expect.any(String) }) })
    )
    expect(prismaMock.subscription.update).not.toHaveBeenCalled()
  })

  it("seconde relecture : un webhook a lié un autre abonnement entre-temps → rien n'est recopié", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE)
    prismaMock.subscription.findUnique.mockResolvedValue(buildSubscription() as never)
    prismaMock.subscription.updateMany.mockResolvedValue({ count: 0 } as never)
    const r = await forceSyncSubscription("society-1")
    expect(r.success).toBe(false)
    expect(r.error).toContain("actualisez la page")
  })
})

describe("syncAllAdminSubscriptions", () => {
  it("erreur si non authentifié", async () => {
    mockUnauthenticated()
    const r = await syncAllAdminSubscriptions()
    expect(r.success).toBe(false)
  })

  it("retourne 0 si aucune société admin", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    prismaMock.userSociety.findMany.mockResolvedValue([] as never)
    const r = await syncAllAdminSubscriptions()
    expect(r.success).toBe(true)
    expect(r.data?.synced).toBe(0)
  })

  it("synchronise les abonnements Stripe des sociétés admin", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE)
    prismaMock.userSociety.findMany.mockResolvedValue([{ societyId: "society-1" }] as never)
    prismaMock.subscription.findMany.mockResolvedValue([buildSubscription()] as never)
    prismaMock.subscription.findUnique.mockResolvedValue(buildSubscription() as never)
    prismaMock.subscription.update.mockResolvedValue(buildSubscription() as never)
    const r = await syncAllAdminSubscriptions()
    expect(r.success).toBe(true)
    expect(r.data?.synced).toBe(1)
  })
})

describe("getSubscription — branches syncFromStripeIfNeeded (lignes 69, 90-92, 141-142, 168-169)", () => {
  it("retourne les données locales si Stripe échoue (lignes 90-92)", async () => {
    const { getStripe } = await import("@/lib/stripe")
    vi.mocked(getStripe).mockReturnValueOnce({
      subscriptions: { retrieve: vi.fn().mockRejectedValue(new Error("Stripe down")) },
    } as never)
    mockAuthSession(UserRole.LECTURE)
    prismaMock.subscription.findUnique.mockResolvedValue(buildSubscription() as never)
    const r = await getSubscription("society-1")
    expect(r.success).toBe(true)
    expect(r.data?.planId).toBe("STARTER")
  })

  it("met à jour la BDD et propage currentPeriodEnd + trialEnd (lignes 69, 141-142)", async () => {
    const { getStripe } = await import("@/lib/stripe")
    vi.mocked(getStripe).mockReturnValueOnce({
      subscriptions: {
        retrieve: vi.fn().mockResolvedValue({
          status: "active",
          items: { data: [{ price: { id: "price_starter_m" }, current_period_end: 1800000000 }] },
          customer: "cus_test",
          cancel_at: null,
          trial_end: 1800000000,
        }),
        update: vi.fn().mockResolvedValue({}),
      },
    } as never)
    mockAuthSession(UserRole.LECTURE)
    prismaMock.subscription.findUnique.mockResolvedValue(
      buildSubscription({ status: "PAST_DUE", trialEnd: null, currentPeriodEnd: null }) as never
    )
    prismaMock.subscription.update.mockResolvedValue(buildSubscription({ status: "ACTIVE" }) as never)
    const r = await getSubscription("society-1")
    expect(r.success).toBe(true)
  })

  it("retourne une erreur générique si la BDD échoue (lignes 168-169)", async () => {
    mockAuthSession(UserRole.LECTURE)
    prismaMock.subscription.findUnique.mockRejectedValue(new Error("DB error"))
    const r = await getSubscription("society-1")
    expect(r.success).toBe(false)
    expect(r.error).toContain("récupération")
  })
})

describe("forceSyncSubscription — ForbiddenError et erreur générique (lignes 257-259)", () => {
  it("retourne une erreur si rôle insuffisant (ligne 257)", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    const r = await forceSyncSubscription("society-1")
    expect(r.success).toBe(false)
    expect(r.error).toMatch(/insuffisantes|refus/i)
  })

  it("retourne une erreur générique si Stripe échoue (lignes 258-259)", async () => {
    const { getStripe } = await import("@/lib/stripe")
    vi.mocked(getStripe).mockReturnValueOnce({
      subscriptions: { retrieve: vi.fn().mockRejectedValue(new Error("Stripe error")) },
    } as never)
    mockAuthSession(UserRole.ADMIN_SOCIETE)
    prismaMock.subscription.findUnique.mockResolvedValue(buildSubscription() as never)
    const r = await forceSyncSubscription("society-1")
    expect(r.success).toBe(false)
    expect(r.error).toContain("synchronisation")
  })
})

describe("openBillingPortal — erreur générique (lignes 289-290)", () => {
  it("retourne une erreur si createCustomerPortalSession échoue", async () => {
    const { createCustomerPortalSession } = await import("@/lib/stripe")
    vi.mocked(createCustomerPortalSession).mockRejectedValueOnce(new Error("Stripe error"))
    mockAuthSession(UserRole.ADMIN_SOCIETE)
    prismaMock.subscription.findUnique.mockResolvedValue(buildSubscription() as never)
    const r = await openBillingPortal("society-1")
    expect(r.success).toBe(false)
    expect(r.error).toContain("portail")
  })
})

describe("getSubscription — subscription null et stripeSubscriptionId absent (lignes 124-130)", () => {
  it("subscription null → ?? right branches lignes 124-128, ligne 130 FALSE", async () => {
    mockAuthSession(UserRole.LECTURE)
    prismaMock.subscription.findUnique.mockResolvedValue(null as never)
    const r = await getSubscription("society-1")
    expect(r.success).toBe(true)
    expect(r.data?.planId).toBe("STARTER")
    expect(r.data?.status).toBe("TRIALING")
  })

  it("subscription sans stripeSubscriptionId → ligne 130 FALSE (skip Stripe sync)", async () => {
    mockAuthSession(UserRole.LECTURE)
    prismaMock.subscription.findUnique.mockResolvedValue(buildSubscription({ stripeSubscriptionId: null }) as never)
    const r = await getSubscription("society-1")
    expect(r.success).toBe(true)
    expect(r.data?.planId).toBe("STARTER")
  })
})

describe("syncFromStripeIfNeeded — branches lignes 40-87 via getSubscription", () => {
  it("Stripe status inconnu → ?? 'INCOMPLETE' ligne 54", async () => {
    const { getStripe } = await import("@/lib/stripe")
    vi.mocked(getStripe).mockReturnValueOnce({
      subscriptions: {
        retrieve: vi.fn().mockResolvedValue({
          status: "unknown_status",
          items: { data: [{ price: { id: "price_starter_m" } }] },
          customer: "cus_test",
          cancel_at: null,
          trial_end: null,
        }),
      },
    } as never)
    mockAuthSession(UserRole.LECTURE)
    prismaMock.subscription.findUnique.mockResolvedValue(buildSubscription({ status: "TRIALING" }) as never)
    prismaMock.subscription.update.mockResolvedValue(buildSubscription({ status: "INCOMPLETE" }) as never)
    const r = await getSubscription("society-1")
    expect(r.success).toBe(true)
    expect(r.data?.status).toBe("INCOMPLETE")
  })

  it("items vide + metadata planId → ligne 40 FALSE + ligne 41 middle branch", async () => {
    const { getStripe } = await import("@/lib/stripe")
    vi.mocked(getStripe).mockReturnValueOnce({
      subscriptions: {
        retrieve: vi.fn().mockResolvedValue({
          status: "active",
          items: { data: [] },
          metadata: { planId: "PRO" },
          customer: "cus_test",
          cancel_at: null,
          trial_end: null,
        }),
      },
    } as never)
    mockAuthSession(UserRole.LECTURE)
    prismaMock.subscription.findUnique.mockResolvedValue(buildSubscription({ planId: "STARTER", status: "TRIALING" }) as never)
    prismaMock.subscription.update.mockResolvedValue(buildSubscription({ planId: "PRO", status: "ACTIVE" }) as never)
    const r = await getSubscription("society-1")
    expect(r.success).toBe(true)
    expect(r.data?.planId).toBe("PRO")
  })

  it("items vide + metadata vide → resolvedPlanId null → ?? planId ligne 83", async () => {
    const { getStripe } = await import("@/lib/stripe")
    vi.mocked(getStripe).mockReturnValueOnce({
      subscriptions: {
        retrieve: vi.fn().mockResolvedValue({
          status: "active",
          items: { data: [] },
          metadata: {},
          customer: "cus_test",
          cancel_at: null,
          trial_end: null,
        }),
      },
    } as never)
    mockAuthSession(UserRole.LECTURE)
    prismaMock.subscription.findUnique.mockResolvedValue(buildSubscription({ planId: "STARTER" }) as never)
    prismaMock.subscription.update.mockResolvedValue(buildSubscription() as never)
    const r = await getSubscription("society-1")
    expect(r.success).toBe(true)
    expect(r.data?.planId).toBe("STARTER")
  })

  it("cancel_at Stripe non null → branch TRUE lignes 77/87", async () => {
    const { getStripe } = await import("@/lib/stripe")
    vi.mocked(getStripe).mockReturnValueOnce({
      subscriptions: {
        retrieve: vi.fn().mockResolvedValue({
          status: "active",
          items: { data: [{ price: { id: "price_starter_m" } }] },
          customer: "cus_test",
          cancel_at: 1800000000,
          trial_end: null,
        }),
      },
    } as never)
    mockAuthSession(UserRole.LECTURE)
    prismaMock.subscription.findUnique.mockResolvedValue(buildSubscription({ cancelAt: null, status: "TRIALING" }) as never)
    prismaMock.subscription.update.mockResolvedValue(buildSubscription() as never)
    const r = await getSubscription("society-1")
    expect(r.success).toBe(true)
    expect(r.data?.cancelAt).toBeTruthy()
  })

  it("current_period_end non numérique → periodEnd null (ligne 59-61 FALSE)", async () => {
    const { getStripe } = await import("@/lib/stripe")
    vi.mocked(getStripe).mockReturnValueOnce({
      subscriptions: {
        retrieve: vi.fn().mockResolvedValue({
          status: "active",
          items: { data: [{ price: { id: "price_starter_m" }, current_period_end: "not-a-number" }] },
          customer: "cus_test",
          cancel_at: null,
          trial_end: null,
        }),
      },
    } as never)
    mockAuthSession(UserRole.LECTURE)
    prismaMock.subscription.findUnique.mockResolvedValue(buildSubscription({ currentPeriodEnd: null }) as never)
    prismaMock.subscription.update.mockResolvedValue(buildSubscription() as never)
    const r = await getSubscription("society-1")
    expect(r.success).toBe(true)
  })

  it("priceId changé mais même planId → ligne 66 TRUE branch (priceId !== stripePriceId)", async () => {
    const { getStripe } = await import("@/lib/stripe")
    vi.mocked(getStripe).mockReturnValueOnce({
      subscriptions: {
        retrieve: vi.fn().mockResolvedValue({
          status: "active",
          items: { data: [{ price: { id: "price_starter_y" } }] }, // yearly vs monthly
          customer: "cus_test",
          cancel_at: null,
          trial_end: null,
        }),
      },
    } as never)
    mockAuthSession(UserRole.LECTURE)
    prismaMock.subscription.findUnique.mockResolvedValue(
      buildSubscription({ planId: "STARTER", status: "ACTIVE", stripePriceId: "price_starter_m" }) as never
    )
    prismaMock.subscription.update.mockResolvedValue(buildSubscription({ stripePriceId: "price_starter_y" }) as never)
    const r = await getSubscription("society-1")
    expect(r.success).toBe(true)
    expect(r.data?.planId).toBe("STARTER")
  })

  it("resolvedPlanId null + changement status → ligne 72 right ?? subscription.planId dans needsUpdate", async () => {
    const { getStripe } = await import("@/lib/stripe")
    vi.mocked(getStripe).mockReturnValueOnce({
      subscriptions: {
        retrieve: vi.fn().mockResolvedValue({
          status: "active",
          items: { data: [] }, // priceId null → resolvedPlanId null
          metadata: {},
          customer: "cus_test",
          cancel_at: null,
          trial_end: null,
        }),
      },
    } as never)
    mockAuthSession(UserRole.LECTURE)
    prismaMock.subscription.findUnique.mockResolvedValue(
      buildSubscription({ planId: "STARTER", status: "TRIALING" }) as never
    )
    prismaMock.subscription.update.mockResolvedValue(buildSubscription({ status: "ACTIVE" }) as never)
    const r = await getSubscription("society-1")
    expect(r.success).toBe(true)
    expect(r.data?.planId).toBe("STARTER")
  })
})

describe("forceSyncSubscription — branches lignes 227-250", () => {
  it("items Stripe vides + status inconnu → lignes 227 null, 228 FALSE+right, 234 ?? INCOMPLETE", async () => {
    const { getStripe } = await import("@/lib/stripe")
    vi.mocked(getStripe).mockReturnValueOnce({
      subscriptions: {
        retrieve: vi.fn().mockResolvedValue({
          status: "mystery_status",
          items: { data: [] }, // priceId null
          customer: "cus_test",
          cancel_at: null,
          trial_end: null,
        }),
        update: vi.fn().mockResolvedValue({}),
      },
    } as never)
    mockAuthSession(UserRole.ADMIN_SOCIETE)
    prismaMock.subscription.findUnique.mockResolvedValue(buildSubscription({ status: "ACTIVE" }) as never)
    prismaMock.subscription.updateMany.mockResolvedValue({ count: 1 } as never)
    const r = await forceSyncSubscription("society-1")
    expect(r.success).toBe(true)
    expect(r.data?.status).toBe("INCOMPLETE")
    expect(r.data?.planId).toBe("STARTER") // resolvedPlanId null → ?? subscription.planId
  })

  it("current_period_end numérique + trial_end + cancel_at → branches TRUE lignes 237-250", async () => {
    const { getStripe } = await import("@/lib/stripe")
    vi.mocked(getStripe).mockReturnValueOnce({
      subscriptions: {
        retrieve: vi.fn().mockResolvedValue({
          status: "active",
          items: { data: [{ price: { id: "price_starter_m" }, current_period_end: 1800000000 }] },
          customer: "cus_test",
          cancel_at: 1900000000,
          trial_end: 1800000000,
        }),
        update: vi.fn().mockResolvedValue({}),
      },
    } as never)
    mockAuthSession(UserRole.ADMIN_SOCIETE)
    prismaMock.subscription.findUnique.mockResolvedValue(buildSubscription() as never)
    prismaMock.subscription.updateMany.mockResolvedValue({ count: 1 } as never)
    const r = await forceSyncSubscription("society-1")
    expect(r.success).toBe(true)
  })

  it("customer non-string (objet) → ligne 246 FALSE branch (subscription.stripeCustomerId utilisé)", async () => {
    const { getStripe } = await import("@/lib/stripe")
    vi.mocked(getStripe).mockReturnValueOnce({
      subscriptions: {
        retrieve: vi.fn().mockResolvedValue({
          status: "active",
          items: { data: [{ price: { id: "price_starter_m" } }] },
          customer: { id: "cus_nested" }, // object, not string
          cancel_at: null,
          trial_end: null,
        }),
        update: vi.fn().mockResolvedValue({}),
      },
    } as never)
    mockAuthSession(UserRole.ADMIN_SOCIETE)
    prismaMock.subscription.findUnique.mockResolvedValue(buildSubscription() as never)
    prismaMock.subscription.updateMany.mockResolvedValue({ count: 1 } as never)
    const r = await forceSyncSubscription("society-1")
    expect(r.success).toBe(true)
  })
})

describe("syncAllAdminSubscriptions — branches manquantes (lignes 322, 341-342)", () => {
  it("saute les abonnements sans stripeSubscriptionId (ligne 322)", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE)
    prismaMock.userSociety.findMany.mockResolvedValue([{ societyId: "society-1" }] as never)
    prismaMock.subscription.findMany.mockResolvedValue([
      buildSubscription({ stripeSubscriptionId: null }),
    ] as never)
    const r = await syncAllAdminSubscriptions()
    expect(r.success).toBe(true)
    expect(r.data?.synced).toBe(0)
  })

  it("retourne une erreur générique si la BDD échoue (lignes 341-342)", async () => {
    mockAuthSession(UserRole.LECTURE)
    prismaMock.userSociety.findMany.mockRejectedValue(new Error("DB error"))
    const r = await syncAllAdminSubscriptions()
    expect(r.success).toBe(false)
    expect(r.error).toContain("synchronisation")
  })
})

describe("cancelCurrentSubscription — erreur générique (lignes 370-371)", () => {
  it("retourne une erreur si subscriptions.update Stripe échoue", async () => {
    const { getStripe } = await import("@/lib/stripe")
    vi.mocked(getStripe).mockReturnValueOnce({
      subscriptions: { update: vi.fn().mockRejectedValue(new Error("Stripe error")) },
    } as never)
    mockAuthSession(UserRole.ADMIN_SOCIETE)
    prismaMock.subscription.findUnique.mockResolvedValue(buildSubscription() as never)
    const r = await cancelCurrentSubscription("society-1")
    expect(r.success).toBe(false)
    expect(r.error).toContain("annulation")
  })
})

describe("getSubscription — planId null quand Stripe échoue → B14 arm1 L93", () => {
  it("retourne STARTER si planId est null et Stripe échoue", async () => {
    const { getStripe } = await import("@/lib/stripe")
    vi.mocked(getStripe).mockReturnValueOnce({
      subscriptions: { retrieve: vi.fn().mockRejectedValue(new Error("Stripe down")) },
    } as never)
    mockAuthSession(UserRole.LECTURE)
    prismaMock.subscription.findUnique.mockResolvedValue(
      buildSubscription({ planId: null }) as never
    )
    const r = await getSubscription("society-1")
    expect(r.success).toBe(true)
    expect(r.data?.planId).toBe("STARTER")
  })
})

// ─── Sécurité : rôle requis et upgrade en attente de paiement ────────────────

describe("changeSubscriptionPlan — réservé à ADMIN_SOCIETE", () => {
  it("changeSubscriptionPlan refuse un GESTIONNAIRE", async () => {
    mockAuthSession(UserRole.GESTIONNAIRE)
    const r = await changeSubscriptionPlan("society-1", "PRO" as never, "monthly")
    expect(r.success).toBe(false)
    expect(prismaMock.subscription.update).not.toHaveBeenCalled()
  })
})

describe("changeSubscriptionPlan — upgrade avec pending_if_incomplete", () => {
  function mockStripe(updatedSub: Record<string, unknown>) {
    const update = vi.fn().mockResolvedValue({})
    const retrieve = vi.fn()
      .mockResolvedValueOnce({ status: "active", default_tax_rates: [{ active: true, inclusive: false, percentage: 20, country: "FR" }], items: { data: [{ id: "si_1", price: { id: "price_starter_m" } }] } })
      .mockResolvedValueOnce(updatedSub)
    return { update, retrieve }
  }

  it("upgrade : payment_behavior pending_if_incomplete, puis métadonnée planId après paiement", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE)
    prismaMock.subscription.findUnique.mockResolvedValue(buildSubscription() as never)
    const { getStripe } = await import("@/lib/stripe")
    const { update, retrieve } = mockStripe({
      status: "active",
      items: { data: [{ id: "si_1", price: { id: "price_pro_m" } }] },
      latest_invoice: { id: "in_1", status: "paid", amount_due: 100, hosted_invoice_url: null, payment_intent: { status: "succeeded" } },
      pending_update: null,
    })
    vi.mocked(getStripe).mockReturnValue({ subscriptions: { update, retrieve } } as never)
    prismaMock.subscription.updateMany.mockResolvedValue({ count: 1 } as never)

    const r = await changeSubscriptionPlan("society-1", "PRO" as never, "monthly")
    expect(r).toEqual({ success: true, data: { updated: true } })
    expect(update).toHaveBeenNthCalledWith(1, "sub_stripe_1", expect.objectContaining({
      payment_behavior: "pending_if_incomplete",
      items: [{ id: "si_1", price: "price_pro_m" }],
    }))
    expect(update.mock.calls[0][1]).not.toHaveProperty("metadata")
    expect(update).toHaveBeenNthCalledWith(2, "sub_stripe_1", { metadata: { societyId: "society-1", planId: "PRO" } })
    // Réécriture conditionnelle après Stripe, hors de toute transaction (relecture R13).
    expect(prismaMock.subscription.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: { societyId: "society-1", stripeSubscriptionId: "sub_stripe_1", status: { not: "CANCELED" } },
      data: expect.objectContaining({ planId: "PRO" }),
    }))
    // Réservation « changement en cours » posée avec une valeur unique, puis retirée
    // seulement si elle est encore la sienne (relecture R14, point 1).
    expect(prismaMock.verificationToken.create).toHaveBeenCalledTimes(1)
    const posed = prismaMock.verificationToken.create.mock.calls[0][0].data
    expect(posed.identifier).toBe("mygestia:owner-billing-change")
    expect(posed.token).toMatch(/^owner-billing-change:.+#[0-9a-f-]{36}$/)
    expect(new Date(posed.expires).getTime() - Date.now()).toBeGreaterThan(5 * 60_000)
    expect(prismaMock.verificationToken.deleteMany).toHaveBeenLastCalledWith({ where: { identifier: "mygestia:owner-billing-change", token: posed.token } })
  })

  it("Stripe modifié puis relecture Stripe en échec : message d'information, réservation laissée au webhook (relecture R14, point 2)", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE)
    prismaMock.subscription.findUnique.mockResolvedValue(buildSubscription() as never)
    const { getStripe } = await import("@/lib/stripe")
    const update = vi.fn().mockResolvedValue({})
    const retrieve = vi.fn()
      .mockResolvedValueOnce({ status: "active", default_tax_rates: [{ active: true, inclusive: false, percentage: 20, country: "FR" }], items: { data: [{ id: "si_1", price: { id: "price_pro_m" } }] } })
      .mockRejectedValueOnce(new Error("Stripe injoignable"))
    vi.mocked(getStripe).mockReturnValue({ subscriptions: { update, retrieve } } as never)
    prismaMock.subscription.updateMany.mockResolvedValue({ count: 1 } as never)

    // Rétrogradation Pro → Starter : la modification est acceptée par Stripe.
    const r = await changeSubscriptionPlan("society-1", "STARTER" as never, "monthly")
    expect(r).toEqual({ success: true, data: { updated: true, notice: "Votre formule a été modifiée chez Stripe ; l'affichage sera mis à jour sous peu." } })
    expect(update).toHaveBeenCalledTimes(1)
    const posed = prismaMock.verificationToken.create.mock.calls[0][0].data
    // Réservation non retirée : marquée pour le webhook (elle bloque toujours les créations).
    expect(prismaMock.verificationToken.deleteMany).not.toHaveBeenCalledWith({ where: { identifier: "mygestia:owner-billing-change", token: posed.token } })
    expect(prismaMock.verificationToken.updateMany).toHaveBeenCalledWith({
      where: { identifier: "mygestia:owner-billing-change", token: posed.token },
      data: { token: `${posed.token}#attente-webhook:society-1` },
    })
    // Base non réécrite avec un état non relu.
    expect(prismaMock.subscription.updateMany).not.toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ societyId: "society-1" }) }))
  })

  it("résiliation reçue pendant le changement : fiche CANCELED non réécrite, réservation retirée (relecture R14, point 4)", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE)
    prismaMock.subscription.findUnique.mockResolvedValue(buildSubscription() as never)
    const { getStripe } = await import("@/lib/stripe")
    const update = vi.fn().mockResolvedValue({})
    const retrieve = vi.fn()
      .mockResolvedValueOnce({ status: "active", default_tax_rates: [{ active: true, inclusive: false, percentage: 20, country: "FR" }], items: { data: [{ id: "si_1", price: { id: "price_starter_m" } }] } })
      .mockResolvedValueOnce({ status: "active", default_tax_rates: [{ active: true, inclusive: false, percentage: 20, country: "FR" }], items: { data: [{ id: "si_1", price: { id: "price_pro_m" } }] }, latest_invoice: null, pending_update: null })
    vi.mocked(getStripe).mockReturnValue({ subscriptions: { update, retrieve } } as never)
    // Le webhook a passé la fiche à CANCELED : la condition status ≠ CANCELED ne touche aucune ligne.
    prismaMock.subscription.updateMany.mockResolvedValue({ count: 0 } as never)

    const r = await changeSubscriptionPlan("society-1", "PRO" as never, "monthly")
    expect(r).toEqual({ success: true, data: { updated: true, notice: "Votre formule a été modifiée chez Stripe ; l'affichage sera mis à jour sous peu." } })
    expect(prismaMock.subscription.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: expect.objectContaining({ status: { not: "CANCELED" } }),
    }))
    const posed = prismaMock.verificationToken.create.mock.calls[0][0].data
    expect(prismaMock.verificationToken.deleteMany).toHaveBeenLastCalledWith({ where: { identifier: "mygestia:owner-billing-change", token: posed.token } })
    expect(prismaMock.verificationToken.updateMany).not.toHaveBeenCalled()
  })

  it("échec Stripe AVANT toute modification : erreur, réservation retirée", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE)
    prismaMock.subscription.findUnique.mockResolvedValue(buildSubscription() as never)
    const { getStripe } = await import("@/lib/stripe")
    const update = vi.fn().mockRejectedValue(new Error("Stripe injoignable"))
    const retrieve = vi.fn().mockResolvedValueOnce({ status: "active", default_tax_rates: [{ active: true, inclusive: false, percentage: 20, country: "FR" }], items: { data: [{ id: "si_1", price: { id: "price_pro_m" } }] } })
    vi.mocked(getStripe).mockReturnValue({ subscriptions: { update, retrieve } } as never)

    const r = await changeSubscriptionPlan("society-1", "STARTER" as never, "monthly")
    expect(r).toEqual({ success: false, error: "Erreur lors du changement de plan" })
    const posed = prismaMock.verificationToken.create.mock.calls[0][0].data
    expect(prismaMock.verificationToken.deleteMany).toHaveBeenLastCalledWith({ where: { identifier: "mygestia:owner-billing-change", token: posed.token } })
    expect(prismaMock.verificationToken.updateMany).not.toHaveBeenCalled()
  })

  it("Stripe modifié mais base non mise à jour : message d'information, pas d'erreur sèche (relecture R13)", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE)
    prismaMock.subscription.findUnique.mockResolvedValue(buildSubscription() as never)
    const { getStripe } = await import("@/lib/stripe")
    const { update, retrieve } = mockStripe({
      status: "active",
      items: { data: [{ id: "si_1", price: { id: "price_pro_m" } }] },
      latest_invoice: { id: "in_1", status: "paid", amount_due: 100, hosted_invoice_url: null, payment_intent: { status: "succeeded" } },
      pending_update: null,
    })
    vi.mocked(getStripe).mockReturnValue({ subscriptions: { update, retrieve } } as never)
    // Seule la réécriture finale (par société et abonnement Stripe) échoue.
    prismaMock.subscription.updateMany.mockImplementation((async (args: { where: { societyId?: string } }) => {
      if (args.where.societyId) throw new Error("base indisponible")
      return { count: 1 }
    }) as never)

    const r = await changeSubscriptionPlan("society-1", "PRO" as never, "monthly")
    expect(r).toEqual({ success: true, data: { updated: true, notice: "Votre formule a été modifiée chez Stripe ; l'affichage sera mis à jour sous peu." } })
    expect(prismaMock.verificationToken.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { token: expect.stringMatching(/#attente-webhook:society-1$/) } }))
  })

  it("changement d'abonnement déjà en cours pour le propriétaire : refus clair, aucun appel de modification Stripe", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE)
    prismaMock.subscription.findUnique.mockResolvedValue(buildSubscription() as never)
    prismaMock.verificationToken.findFirst.mockResolvedValue({ identifier: "mygestia:owner-billing-change", token: "owner-billing-change:u#r", expires: new Date(Date.now() + 60_000) } as never)
    const { getStripe } = await import("@/lib/stripe")
    const { update, retrieve } = mockStripe({ status: "active", items: { data: [] } })
    vi.mocked(getStripe).mockReturnValue({ subscriptions: { update, retrieve } } as never)

    const r = await changeSubscriptionPlan("society-1", "PRO" as never, "monthly")
    expect(r).toEqual({ success: false, error: "Un changement d'abonnement est en cours, réessayez dans un instant." })
    expect(update).not.toHaveBeenCalled()
  })

  it("upgrade dont le paiement reste en attente : offre inchangée, renvoi vers la facture", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE)
    prismaMock.subscription.findUnique.mockResolvedValue(buildSubscription() as never)
    const { getStripe } = await import("@/lib/stripe")
    const { update, retrieve } = mockStripe({
      status: "active",
      items: { data: [{ id: "si_1", price: { id: "price_starter_m" } }] },
      latest_invoice: { id: "in_1", status: "open", amount_due: 100, hosted_invoice_url: "https://invoice.stripe.com/i/1", payment_intent: { status: "processing" } },
      pending_update: { expires_at: 123 },
    })
    vi.mocked(getStripe).mockReturnValue({ subscriptions: { update, retrieve } } as never)

    const r = await changeSubscriptionPlan("society-1", "PRO" as never, "monthly")
    expect(r).toEqual({ success: true, data: { url: "https://invoice.stripe.com/i/1" } })
    expect(update).toHaveBeenCalledTimes(1)
    expect(prismaMock.subscription.update).not.toHaveBeenCalled()
  })

  it("downgrade : pas de pending_if_incomplete", async () => {
    mockAuthSession(UserRole.ADMIN_SOCIETE)
    prismaMock.subscription.findUnique.mockResolvedValue(buildSubscription({ planId: "PRO", stripePriceId: "price_pro_m" }) as never)
    prismaMock.userSociety.count.mockResolvedValue(1)
    prismaMock.lot.count.mockResolvedValue(1)
    const { getStripe } = await import("@/lib/stripe")
    const update = vi.fn().mockResolvedValue({})
    const retrieve = vi.fn()
      .mockResolvedValueOnce({ status: "active", default_tax_rates: [{ active: true, inclusive: false, percentage: 20, country: "FR" }], items: { data: [{ id: "si_1", price: { id: "price_pro_m" } }] } })
      .mockResolvedValueOnce({ status: "active", default_tax_rates: [{ active: true, inclusive: false, percentage: 20, country: "FR" }], items: { data: [{ id: "si_1", price: { id: "price_starter_m" } }] }, latest_invoice: null })
    vi.mocked(getStripe).mockReturnValue({ subscriptions: { update, retrieve } } as never)

    const r = await changeSubscriptionPlan("society-1", "STARTER" as never, "monthly")
    expect(r.success).toBe(true)
    expect(update.mock.calls[0][1]).not.toHaveProperty("payment_behavior")
    expect(update.mock.calls[0][1]).toHaveProperty("metadata", { societyId: "society-1", planId: "STARTER" })
  })
})

// ─── Audit Codex du 16/12/2026, A185 : Stripe indisponible pendant la synchronisation ───

describe("synchronisation quand Stripe est indisponible (A185)", () => {
  async function stripeEnPanne() {
    const { getStripe } = await import("@/lib/stripe")
    vi.mocked(getStripe).mockReturnValue({
      subscriptions: {
        retrieve: vi.fn().mockRejectedValue(new Error("Stripe indisponible")),
        search: vi.fn().mockRejectedValue(new Error("Stripe indisponible")),
      },
    } as never)
    vi.spyOn(console, "error").mockImplementation(() => {})
  }

  it("getSubscription renvoie les dates enregistrées (résiliation comprise) et non null", async () => {
    await stripeEnPanne()
    mockAuthSession(UserRole.LECTURE)
    prismaMock.subscription.findUnique.mockResolvedValue(
      buildSubscription({
        cancelAt: new Date("2027-01-31T00:00:00.000Z"),
        currentPeriodEnd: new Date("2027-01-31T00:00:00.000Z"),
        trialEnd: new Date("2026-11-30T00:00:00.000Z"),
      }) as never
    )
    const r = await getSubscription("society-1")
    expect(r.success).toBe(true)
    expect(r.data?.cancelAt).toBe("2027-01-31T00:00:00.000Z")
    expect(r.data?.currentPeriodEnd).toBe("2027-01-31T00:00:00.000Z")
    expect(r.data?.trialEnd).toBe("2026-11-30T00:00:00.000Z")
    expect(prismaMock.subscription.update).not.toHaveBeenCalled()
  })

  it("syncAllAdminSubscriptions compte l'abonnement en échec, pas comme synchronisé", async () => {
    await stripeEnPanne()
    mockAuthSession(UserRole.ADMIN_SOCIETE)
    prismaMock.userSociety.findMany.mockResolvedValue([{ societyId: "society-1" }, { societyId: "society-2" }] as never)
    prismaMock.subscription.findMany.mockResolvedValue([
      buildSubscription(),
      buildSubscription({ id: "sub-2", societyId: "society-2", stripeSubscriptionId: null }),
    ] as never)
    const r = await syncAllAdminSubscriptions()
    expect(r.success).toBe(true)
    expect(r.data?.synced).toBe(0)
    expect(r.data?.failed).toBe(2)
  })
})

// ─── Seconde relecture adverse : liaison d'un abonnement retrouvé par la recherche ───

describe("syncAllAdminSubscriptions — abonnement retrouvé par métadonnée", () => {
  it("lie le plus récent des abonnements facturables, pas un abonnement résilié", async () => {
    const { getStripe } = await import("@/lib/stripe")
    const search = vi.fn().mockResolvedValue({
      data: [
        { id: "sub_resilie", status: "canceled", created: 1900000000, customer: "cus_1", items: { data: [] }, metadata: {} },
        { id: "sub_actif", status: "active", created: 1800000000, customer: "cus_1", items: { data: [{ price: { id: "price_pro_m" } }] }, metadata: {} },
      ],
    })
    vi.mocked(getStripe).mockReturnValue({ subscriptions: { search, retrieve: vi.fn() } } as never)
    mockAuthSession(UserRole.ADMIN_SOCIETE)
    prismaMock.userSociety.findMany.mockResolvedValue([{ societyId: "society-1" }] as never)
    prismaMock.subscription.findMany.mockResolvedValue([buildSubscription({ stripeSubscriptionId: null })] as never)
    prismaMock.subscription.updateMany.mockResolvedValue({ count: 1 } as never)
    const r = await syncAllAdminSubscriptions()
    expect(r.success).toBe(true)
    expect(search).toHaveBeenCalledWith(expect.objectContaining({ limit: 20 }))
    expect(prismaMock.subscription.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ stripeSubscriptionId: "sub_actif" }) })
    )
  })
})
