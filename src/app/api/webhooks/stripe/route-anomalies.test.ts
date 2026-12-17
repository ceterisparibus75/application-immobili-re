/**
 * Relecture R12, point 3 : un changement fait dans le portail Stripe (rétrogradation hors
 * quota, second abonnement) est TOUJOURS appliqué, puis signalé au support (Sentry seul,
 * décision « Support seul » du 17/12/2026), sans faire échouer le webhook.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

vi.mock("@/lib/env", () => ({ env: process.env }));
vi.mock("@/lib/webhook-rate-limit", () => ({ enforceWebhookRateLimit: vi.fn(async () => null) }));
const mocks = vi.hoisted(() => ({
  constructEvent: vi.fn(),
  retrieveSubscription: vi.fn(),
  loadScope: vi.fn(),
  reportError: vi.fn(),
  createAuditLog: vi.fn(),
}));
vi.mock("@/lib/stripe", () => ({
  getStripe: vi.fn(() => ({
    webhooks: { constructEvent: mocks.constructEvent },
    subscriptions: { retrieve: mocks.retrieveSubscription },
  })),
  planIdFromPriceId: vi.fn(() => "STARTER"),
  PLANS: {
    STARTER: { name: "Starter", maxLots: 20, maxSocieties: 1, maxUsers: 2, features: [] },
    PRO: { name: "Pro", maxLots: 50, maxSocieties: 3, maxUsers: 5, features: [] },
    ENTERPRISE: { name: "Enterprise", maxLots: -1, maxSocieties: -1, maxUsers: -1, features: [] },
  },
}));
vi.mock("@/lib/subscription-coverage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/subscription-coverage")>()),
  loadOwnerScopeForSociety: mocks.loadScope,
}));
vi.mock("@/lib/non-blocking-log", () => ({ reportError: mocks.reportError, logNonBlocking: vi.fn() }));
vi.mock("@/lib/audit", () => ({ createAuditLog: mocks.createAuditLog }));

import { POST } from "./route";
import { computeOwnerCoverage, type CoverageSociety } from "@/lib/subscription-coverage";

const day = (n: number) => new Date(Date.UTC(2026, 0, n));
const live = (planId: string, id: string) => ({ planId, status: "ACTIVE", stripeSubscriptionId: id, trialEnd: null });
function scope(societies: CoverageSociety[]) {
  return { ownerId: "u1", societies, exemptSocietyCount: 0, coverage: computeOwnerCoverage(societies) };
}
const request = () => new Request("http://localhost/api/webhooks/stripe", { method: "POST", body: "{}", headers: { "stripe-signature": "sig" } }) as never;
const stripeSub = { id: "sub_A", customer: "cus_A", status: "active", metadata: { societyId: "A" }, trial_start: null, trial_end: null, cancel_at: null, canceled_at: null, created: 1, items: { data: [{ price: { id: "price_starter" } }] } };

beforeEach(() => {
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
  mocks.reportError.mockReset();
  mocks.createAuditLog.mockReset();
  mocks.loadScope.mockReset();
  mocks.constructEvent.mockReturnValue({ id: "evt_1", type: "customer.subscription.updated", data: { object: stripeSub } });
  mocks.retrieveSubscription.mockResolvedValue(stripeSub);
  prismaMock.subscription.findUnique.mockResolvedValue({ stripeSubscriptionId: "sub_A", status: "ACTIVE" } as never);
  prismaMock.subscription.updateMany.mockResolvedValue({ count: 1 } as never);
});

describe("webhook Stripe — anomalies du modèle « un abonnement par propriétaire »", () => {
  it("rétrogradation Pro → Starter faite dans le portail avec 3 sociétés : état Stripe appliqué, alerte émise", async () => {
    const others = [{ id: "B", name: "SCI B", createdAt: day(2), subscription: null }, { id: "C", name: "SCI C", createdAt: day(3), subscription: null }];
    mocks.loadScope
      .mockResolvedValueOnce(scope([{ id: "A", name: "SCI A", createdAt: day(1), subscription: live("PRO", "sub_A") }, ...others]))
      .mockResolvedValueOnce(scope([{ id: "A", name: "SCI A", createdAt: day(1), subscription: live("STARTER", "sub_A") }, ...others]));

    const response = await POST(request());

    expect(response.status).toBe(200);
    expect(prismaMock.subscription.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ planId: "STARTER", status: "ACTIVE" }) }));
    expect(mocks.reportError).toHaveBeenCalledTimes(1);
    expect(String(mocks.reportError.mock.calls[0][1])).toContain("changement de formule hors quota : 2 société(s)");
    // Décision « Support seul » (17/12/2026) : rien dans le journal d'audit du client.
    // Aucun appel au journal d'audit, quel qu'il soit (relecture R20, m-8).
    expect(mocks.createAuditLog).not.toHaveBeenCalled();
    expect(prismaMock.auditLog.create).not.toHaveBeenCalled();
    expect(mocks.reportError.mock.calls[0][2]).toEqual(expect.objectContaining({ societyId: "A", ownerId: expect.anything() }));
  });

  it("résiliation annulée d'une société rattachée alors qu'un autre abonnement est en cours : appliquée sans coupure, alerte émise (17/12/2026)", async () => {
    const end = new Date(Date.now() + 20 * 86_400_000);
    const owner = { id: "B", name: "SCI B", createdAt: day(1), subscription: live("PRO", "sub_B") };
    mocks.loadScope
      .mockResolvedValueOnce(scope([owner, { id: "A", name: "SCI A", createdAt: day(2), ownerAttachedAt: day(9), subscription: { ...live("STARTER", "sub_A"), cancelAt: end } }]))
      .mockResolvedValueOnce(scope([owner, { id: "A", name: "SCI A", createdAt: day(2), ownerAttachedAt: day(9), subscription: { ...live("STARTER", "sub_A"), cancelAt: null } }]));

    expect((await POST(request())).status).toBe(200);
    // État Stripe appliqué tel quel (aucune résiliation forcée, aucune coupure).
    expect(prismaMock.subscription.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "ACTIVE", cancelAt: null }) }));
    expect(mocks.reportError).toHaveBeenCalledTimes(1);
    expect(String(mocks.reportError.mock.calls[0][1])).toContain("résiliation annulée");
    expect(String(mocks.reportError.mock.calls[0][1])).not.toContain("second abonnement en cours");
    // Aucun appel au journal d'audit, quel qu'il soit (relecture R20, m-8).
    expect(mocks.createAuditLog).not.toHaveBeenCalled();
    expect(prismaMock.auditLog.create).not.toHaveBeenCalled();
  });

  it("résiliation programmée (cancel_at_period_end seul) : fin de période enregistrée comme date de fin, aucune alerte", async () => {
    const periodEnd = 1_900_000_000;
    const programmed = { ...stripeSub, cancel_at: null, cancel_at_period_end: true, items: { data: [{ price: { id: "price_starter" }, current_period_end: periodEnd }] } };
    mocks.constructEvent.mockReturnValue({ id: "evt_2", type: "customer.subscription.updated", data: { object: programmed } });
    mocks.retrieveSubscription.mockResolvedValue(programmed);
    const owner = { id: "B", name: "SCI B", createdAt: day(1), subscription: live("PRO", "sub_B") };
    mocks.loadScope
      .mockResolvedValueOnce(scope([owner, { id: "A", name: "SCI A", createdAt: day(2), subscription: live("STARTER", "sub_A") }]))
      .mockResolvedValueOnce(scope([owner, { id: "A", name: "SCI A", createdAt: day(2), subscription: { ...live("STARTER", "sub_A"), cancelAt: new Date(periodEnd * 1000) } }]));

    expect((await POST(request())).status).toBe(200);
    expect(prismaMock.subscription.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ cancelAt: new Date(periodEnd * 1000) }) }));
    expect(mocks.reportError).not.toHaveBeenCalled();
  });

  it("second abonnement en cours pour le même propriétaire : appliqué, alerte émise", async () => {
    mocks.loadScope
      .mockResolvedValueOnce(scope([{ id: "A", name: "SCI A", createdAt: day(1), subscription: null }, { id: "B", name: "SCI B", createdAt: day(2), subscription: live("PRO", "sub_B") }]))
      .mockResolvedValueOnce(scope([{ id: "A", name: "SCI A", createdAt: day(1), subscription: live("STARTER", "sub_A") }, { id: "B", name: "SCI B", createdAt: day(2), subscription: live("PRO", "sub_B") }]));

    expect((await POST(request())).status).toBe(200);
    expect(String(mocks.reportError.mock.calls[0][1])).toContain("second abonnement en cours");
  });

  it("abonnement hérité impayé qui redevient payé : pas d'alerte « second abonnement » (relecture R13)", async () => {
    const pastDue = { planId: "ENTERPRISE", status: "PAST_DUE", stripeSubscriptionId: "sub_B", trialEnd: null };
    mocks.loadScope
      .mockResolvedValueOnce(scope([{ id: "A", name: "SCI A", createdAt: day(1), subscription: live("ENTERPRISE", "sub_A") }, { id: "B", name: "SCI B", createdAt: day(2), subscription: pastDue }]))
      .mockResolvedValueOnce(scope([{ id: "A", name: "SCI A", createdAt: day(1), subscription: live("ENTERPRISE", "sub_A") }, { id: "B", name: "SCI B", createdAt: day(2), subscription: live("ENTERPRISE", "sub_B") }]));
    expect((await POST(request())).status).toBe(200);
    expect(mocks.reportError).not.toHaveBeenCalled();
  });

  it("paiement en échec (sociétés en lecture seule) : pas d'alerte « changement hors quota » (relecture R13)", async () => {
    const others = [{ id: "B", name: "SCI B", createdAt: day(2), subscription: null }];
    mocks.loadScope
      .mockResolvedValueOnce(scope([{ id: "A", name: "SCI A", createdAt: day(1), subscription: live("PRO", "sub_A") }, ...others]))
      .mockResolvedValueOnce(scope([{ id: "A", name: "SCI A", createdAt: day(1), subscription: { planId: "PRO", status: "PAST_DUE", stripeSubscriptionId: "sub_A", trialEnd: null } }, ...others]));
    expect((await POST(request())).status).toBe(200);
    expect(mocks.reportError).not.toHaveBeenCalled();
  });

  it("changement conforme (montée de formule) : aucune alerte", async () => {
    mocks.loadScope
      .mockResolvedValueOnce(scope([{ id: "A", name: "SCI A", createdAt: day(1), subscription: live("STARTER", "sub_A") }]))
      .mockResolvedValueOnce(scope([{ id: "A", name: "SCI A", createdAt: day(1), subscription: live("PRO", "sub_A") }]));
    expect((await POST(request())).status).toBe(200);
    expect(mocks.reportError).not.toHaveBeenCalled();
  });

  it("contrôle des anomalies en panne : le webhook réussit quand même", async () => {
    mocks.loadScope.mockRejectedValue(new Error("base indisponible"));
    expect((await POST(request())).status).toBe(200);
    expect(prismaMock.subscription.updateMany).toHaveBeenCalled();
  });
});
