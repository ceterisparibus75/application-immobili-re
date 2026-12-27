/**
 * Un seul abonnement par propriétaire (décision du 16/12/2026) : refus d'un second
 * abonnement Stripe. Stripe simulé : aucun appel réseau.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { mockAuthSession } from "@/test/helpers"
import { UserRole } from "@/generated/prisma/client"
import { prismaMock } from "@/test/mocks/prisma"

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }))
const stripeApi = vi.hoisted(() => ({
  customersCreate: vi.fn(),
  subscriptionsList: vi.fn(),
  sessionsList: vi.fn(),
}))
vi.mock("@/lib/stripe", () => ({
  getStripe: vi.fn(() => ({
    customers: { create: stripeApi.customersCreate, update: vi.fn() },
    subscriptions: { list: stripeApi.subscriptionsList, retrieve: vi.fn() },
    checkout: { sessions: { list: stripeApi.sessionsList } },
  })),
  createCheckoutSession: vi.fn().mockResolvedValue("https://checkout.stripe.com/test"),
  createCustomerPortalSession: vi.fn(),
  expireOpenCheckoutSessions: vi.fn().mockResolvedValue(0),
  PLANS: {
    STARTER: { name: "Starter", maxLots: 20, maxSocieties: 1, maxUsers: 2, features: [] },
    PRO: { name: "Pro", maxLots: 50, maxSocieties: 3, maxUsers: 5, features: [] },
    ENTERPRISE: { name: "Enterprise", maxLots: -1, maxSocieties: -1, maxUsers: -1, features: [] },
  },
  PRICE_IDS: { STARTER: { monthly: "price_starter_m", yearly: "" }, PRO: { monthly: "price_pro_m", yearly: "" }, ENTERPRISE: { monthly: "price_ent_m", yearly: "" } },
  planIdFromPriceId: vi.fn(() => null),
}))

import { changeSubscriptionPlan } from "@/actions/subscription"
import { createCheckoutSession } from "@/lib/stripe"

const row = (societyId: string, extra: Record<string, unknown> = {}) => ({
  id: `row-${societyId}`, societyId, planId: "STARTER", status: "CANCELED", stripeCustomerId: null, stripeSubscriptionId: null,
  stripePriceId: null, trialEnd: null, trialUsed: true, currentPeriodEnd: null, cancelAt: null, ...extra,
})

beforeEach(() => {
  vi.mocked(createCheckoutSession).mockClear()
  stripeApi.customersCreate.mockResolvedValue({ id: "cus_B" })
  stripeApi.subscriptionsList.mockResolvedValue({ data: [] })
  stripeApi.sessionsList.mockResolvedValue({ data: [] })
})

function ownerWithTwoSocieties(subA: Record<string, unknown>) {
  mockAuthSession(UserRole.ADMIN_SOCIETE, "society-B")
  prismaMock.society.findUnique.mockResolvedValue({ id: "society-B", legalForm: "PERSONNE_PHYSIQUE", country: "France", postalCode:"75001", updatedAt: new Date(), ownerId: "user-1", isDemo: false, proprietaire: null } as never)
  prismaMock.society.findMany.mockResolvedValue([
    { id: "society-A", name: "SCI Mère", createdAt: new Date("2026-01-01"), proprietaire: null, subscription: subA },
    { id: "society-B", name: "SCI Fille", createdAt: new Date("2026-02-01"), proprietaire: null, subscription: row("society-B") },
  ] as never)
  prismaMock.subscription.findUnique.mockResolvedValue(row("society-B", { stripeCustomerId: "cus_B" }) as never)
  prismaMock.subscription.findMany.mockResolvedValue([row("society-A", subA)] as never)
  prismaMock.userSociety.findFirst.mockResolvedValue({ societyId: "society-A" } as never)
}

describe("refus d'un second abonnement pour le même propriétaire", () => {
  it("un abonnement Enterprise en cours sur une autre société : refus, aucun paiement ouvert", async () => {
    ownerWithTwoSocieties({ planId: "ENTERPRISE", status: "ACTIVE", stripeSubscriptionId: "sub_A", trialEnd: null })
    const r = await changeSubscriptionPlan("society-B", "PRO", "monthly")
    expect(r.success).toBe(false)
    expect(r.error).toContain("un seul abonnement par propriétaire")
    expect(r.error).toContain("« SCI Mère »")
    expect(createCheckoutSession).not.toHaveBeenCalled()
  })

  it("abonnement de l'autre société en échec de paiement (PAST_DUE) : refus aussi (pas de double facturation)", async () => {
    ownerWithTwoSocieties({ planId: "PRO", status: "PAST_DUE", stripeSubscriptionId: "sub_A", trialEnd: null })
    const r = await changeSubscriptionPlan("society-B", "PRO", "monthly")
    expect(r.success).toBe(false)
    expect(r.error).toContain("un seul abonnement par propriétaire")
    expect(createCheckoutSession).not.toHaveBeenCalled()
  })

  it("l'autre société n'a plus de contrat (résilié) : la souscription s'ouvre", async () => {
    ownerWithTwoSocieties({ planId: "PRO", status: "CANCELED", stripeSubscriptionId: "sub_A", trialEnd: null })
    vi.stubEnv("POSTAL_TEST_VAT_RE", "txr_RE")
    const r = await changeSubscriptionPlan("society-B", "PRO", "monthly", { payer:"PART_FR", siret:"" })
    vi.unstubAllEnvs()
    expect(r).toEqual({ success: true, data: { url: "https://checkout.stripe.com/test" } })
    expect(createCheckoutSession).toHaveBeenCalledTimes(1)
  })
})
