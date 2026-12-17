import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

vi.mock("@/lib/env", () => ({ env: process.env }));
// Les scénarios enchaînent plus de requêtes que la limite de débit du webhook.
vi.mock("@/lib/webhook-rate-limit", () => ({ enforceWebhookRateLimit: vi.fn(async () => null) }));

const stripeMocks = vi.hoisted(() => ({
  constructEvent: vi.fn(),
  retrieveSubscription: vi.fn(),
  planIdFromPriceId: vi.fn(),
}));

vi.mock("@/lib/stripe", () => ({
  getStripe: vi.fn(() => ({
    webhooks: { constructEvent: stripeMocks.constructEvent },
    subscriptions: { retrieve: stripeMocks.retrieveSubscription },
  })),
  planIdFromPriceId: stripeMocks.planIdFromPriceId,
}));

import { POST } from "./route";

function webhookRequest(payload: unknown, signature = "sig_test") {
  return new Request("http://localhost/api/webhooks/stripe", {
    method: "POST",
    body: JSON.stringify(payload),
    headers: { "stripe-signature": signature },
  }) as never;
}

function stripeSubscription(overrides: Record<string, unknown> = {}) {
  return {
    id: "sub_1",
    customer: "cus_1",
    status: "active",
    metadata: {},
    trial_start: null,
    trial_end: null,
    cancel_at: null,
    canceled_at: null,
    items: {
      data: [
        {
          price: { id: "price_pro" },
          current_period_start: 1775001600,
          current_period_end: 1777593600,
        },
      ],
    },
    ...overrides,
  };
}

describe("POST /api/webhooks/stripe", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
    stripeMocks.planIdFromPriceId.mockReturnValue("PRO");
    stripeMocks.retrieveSubscription.mockResolvedValue(stripeSubscription());
    prismaMock.subscription.upsert.mockResolvedValue({} as never);
    prismaMock.subscription.create.mockResolvedValue({} as never);
    prismaMock.subscription.findUnique.mockResolvedValue(null);
    prismaMock.subscription.findFirst.mockResolvedValue(null);
    prismaMock.subscription.update.mockResolvedValue({} as never);
  });

  it("retourne 400 si la signature ou le secret webhook manque", async () => {
    const withoutSignature = await POST(
      new Request("http://localhost/api/webhooks/stripe", {
        method: "POST",
        body: "{}",
      }) as never
    );
    expect(withoutSignature.status).toBe(400);

    delete process.env.STRIPE_WEBHOOK_SECRET;
    const withoutSecret = await POST(webhookRequest({}));
    expect(withoutSecret.status).toBe(400);
  });

  it("retourne 400 si Stripe rejette la signature", async () => {
    stripeMocks.constructEvent.mockImplementation(() => {
      throw new Error("bad signature");
    });

    const response = await POST(webhookRequest({ id: "evt_1" }));
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body).toEqual({ error: "Invalid signature" });
    expect(prismaMock.subscription.upsert).not.toHaveBeenCalled();
  });

  it("cree ou met a jour l'abonnement apres un checkout termine", async () => {
    stripeMocks.constructEvent.mockReturnValue({
      type: "checkout.session.completed",
      data: {
        object: {
          metadata: { societyId: "soc-1" },
          customer: "cus_1",
          subscription: "sub_1",
        },
      },
    });

    const response = await POST(webhookRequest({ id: "evt_1" }));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({ received: true });
    expect(stripeMocks.retrieveSubscription).toHaveBeenCalledWith("sub_1");
    expect(prismaMock.subscription.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        societyId: "soc-1",
        stripeCustomerId: "cus_1",
        stripeSubscriptionId: "sub_1",
        stripePriceId: "price_pro",
        planId: "PRO",
        status: "ACTIVE",
        trialUsed: false,
        currentPeriodStart: new Date("2026-04-01T00:00:00.000Z"),
        currentPeriodEnd: new Date("2026-05-01T00:00:00.000Z"),
      }),
    });
  });

  it("marque l'abonnement en retard apres un echec de paiement (ancien format invoice.subscription)", async () => {
    stripeMocks.constructEvent.mockReturnValue({
      type: "invoice.payment_failed",
      data: { object: { subscription: "sub_1" } },
    });
    const local = { id: "local-sub-1", societyId: "soc-1", stripeSubscriptionId: "sub_1", status: "ACTIVE" };
    prismaMock.subscription.findFirst.mockResolvedValue(local as never);
    prismaMock.subscription.findUnique.mockResolvedValue(local as never);
    prismaMock.subscription.updateMany.mockResolvedValue({ count: 1 } as never);
    stripeMocks.retrieveSubscription.mockResolvedValue(stripeSubscription({ status: "past_due" }));

    const response = await POST(webhookRequest({ id: "evt_2" }));

    expect(response.status).toBe(200);
    expect(prismaMock.subscription.updateMany).toHaveBeenCalledWith({
      where: { societyId: "soc-1", stripeSubscriptionId: "sub_1" },
      data: expect.objectContaining({ status: "PAST_DUE" }),
    });
  });

  it("après écriture de l'état Stripe : retire la réservation laissée au webhook par un changement de formule, et elle seule (relecture R14, point 2)", async () => {
    stripeMocks.constructEvent.mockReturnValue({
      type: "invoice.payment_failed",
      data: { object: { subscription: "sub_1" } },
    });
    const local = { id: "local-sub-1", societyId: "soc-1", stripeSubscriptionId: "sub_1", status: "ACTIVE" };
    prismaMock.subscription.findFirst.mockResolvedValue(local as never);
    prismaMock.subscription.findUnique.mockResolvedValue(local as never);
    prismaMock.subscription.updateMany.mockResolvedValue({ count: 1 } as never);
    prismaMock.society.findUnique.mockResolvedValue({ ownerId: "owner-1" } as never);

    const response = await POST(webhookRequest({ id: "evt_res" }));

    expect(response.status).toBe(200);
    expect(prismaMock.verificationToken.deleteMany).toHaveBeenCalledWith({
      where: {
        identifier: "mygestia:owner-billing-change",
        token: { startsWith: "owner-billing-change:owner-1#", endsWith: "#attente-webhook:soc-1" },
      },
    });
  });

  it("écriture refusée (abonnement courant changé) : aucune réservation retirée", async () => {
    stripeMocks.constructEvent.mockReturnValue({
      type: "invoice.payment_failed",
      data: { object: { subscription: "sub_1" } },
    });
    const local = { id: "local-sub-1", societyId: "soc-1", stripeSubscriptionId: "sub_1", status: "ACTIVE" };
    prismaMock.subscription.findFirst.mockResolvedValue(local as never);
    prismaMock.subscription.findUnique.mockResolvedValue(local as never);
    prismaMock.subscription.updateMany.mockResolvedValue({ count: 0 } as never);
    vi.spyOn(console, "error").mockImplementation(() => {});

    const response = await POST(webhookRequest({ id: "evt_res2" }));

    expect(response.status).toBe(500);
    expect(prismaMock.verificationToken.deleteMany).not.toHaveBeenCalled();
  });

  // ─── Audit Codex du 16/12/2026 : A183 (événements tardifs) et A184 (format des factures) ───

  describe("abonnement courant seulement (A183)", () => {
    const localCourant = {
      id: "local-sub-1",
      societyId: "soc-1",
      stripeSubscriptionId: "sub_new",
      planId: "PRO",
      status: "ACTIVE",
    };

    function stripeById(subs: Record<string, ReturnType<typeof stripeSubscription>>) {
      stripeMocks.retrieveSubscription.mockImplementation(async (id: string) => {
        const sub = subs[id];
        if (!sub) throw Object.assign(new Error("No such subscription"), { code: "resource_missing" });
        return sub;
      });
    }

    const ancienStarterResilie = stripeSubscription({
      id: "sub_old",
      status: "canceled",
      created: 1767225600,
      metadata: { societyId: "soc-1" },
      items: { data: [{ price: { id: "price_starter" } }] },
    });
    const courantPro = stripeSubscription({ id: "sub_new", status: "active", created: 1775001600 });

    beforeEach(() => {
      stripeMocks.planIdFromPriceId.mockImplementation((priceId: string) =>
        priceId.includes("starter") ? "STARTER" : "PRO"
      );
      prismaMock.subscription.findUnique.mockResolvedValue(localCourant as never);
      prismaMock.subscription.findFirst.mockImplementation((async (args: { where?: { stripeSubscriptionId?: string } }) =>
        args?.where?.stripeSubscriptionId === "sub_new" ? localCourant : null) as never);
      prismaMock.subscription.updateMany.mockResolvedValue({ count: 1 } as never);
      prismaMock.subscription.create.mockResolvedValue({} as never);
    });

    function expectAucuneEcriture() {
      expect(prismaMock.subscription.upsert).not.toHaveBeenCalled();
      expect(prismaMock.subscription.update).not.toHaveBeenCalled();
      expect(prismaMock.subscription.updateMany).not.toHaveBeenCalled();
      expect(prismaMock.subscription.create).not.toHaveBeenCalled();
    }

    it("ignore un customer.subscription.updated tardif sur un ancien abonnement (PRO ACTIVE reste PRO ACTIVE)", async () => {
      stripeById({ sub_old: ancienStarterResilie, sub_new: courantPro });
      stripeMocks.constructEvent.mockReturnValue({
        id: "evt_old",
        created: 1767225700,
        type: "customer.subscription.updated",
        data: { object: ancienStarterResilie },
      });
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

      const response = await POST(webhookRequest({ id: "evt_old" }));

      expect(response.status).toBe(200);
      expectAucuneEcriture();
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("ignoré"),
        expect.objectContaining({ subscriptionId: "sub_old", currentSubscriptionId: "sub_new" })
      );
      warn.mockRestore();
    });

    it("ignore un checkout.session.completed tardif portant sur un ancien abonnement résilié", async () => {
      stripeById({ sub_old: ancienStarterResilie, sub_new: courantPro });
      stripeMocks.constructEvent.mockReturnValue({
        id: "evt_checkout_old",
        type: "checkout.session.completed",
        data: { object: { metadata: { societyId: "soc-1" }, customer: "cus_1", subscription: "sub_old" } },
      });
      vi.spyOn(console, "warn").mockImplementation(() => {});

      const response = await POST(webhookRequest({ id: "evt_checkout_old" }));

      expect(response.status).toBe(200);
      expectAucuneEcriture();
    });

    it("applique un abonnement plus récent et vivant (changement d'offre par un nouveau paiement)", async () => {
      const ancienActif = stripeSubscription({ id: "sub_new", status: "active", created: 1767225600, items: { data: [{ price: { id: "price_starter" } }] } });
      const nouveau = stripeSubscription({ id: "sub_newer", status: "active", created: 1775001600, metadata: { societyId: "soc-1" } });
      stripeById({ sub_new: ancienActif, sub_newer: nouveau });
      stripeMocks.constructEvent.mockReturnValue({
        id: "evt_newer",
        type: "customer.subscription.created",
        data: { object: nouveau },
      });

      const response = await POST(webhookRequest({ id: "evt_newer" }));

      expect(response.status).toBe(200);
      expect(prismaMock.subscription.updateMany).toHaveBeenCalledWith({
        where: { societyId: "soc-1", stripeSubscriptionId: "sub_new" },
        data: expect.objectContaining({ stripeSubscriptionId: "sub_newer", planId: "PRO", status: "ACTIVE" }),
      });
    });

    it("applique l'état actuel de Stripe et non celui, périmé, porté par l'événement (ordre des événements)", async () => {
      stripeById({ sub_new: courantPro });
      stripeMocks.constructEvent.mockReturnValue({
        id: "evt_stale",
        created: 1767225700,
        type: "customer.subscription.updated",
        data: { object: stripeSubscription({ id: "sub_new", status: "past_due" }) },
      });

      const response = await POST(webhookRequest({ id: "evt_stale" }));

      expect(response.status).toBe(200);
      expect(prismaMock.subscription.updateMany).toHaveBeenCalledWith({
        where: { societyId: "soc-1", stripeSubscriptionId: "sub_new" },
        data: expect.objectContaining({ stripeSubscriptionId: "sub_new", status: "ACTIVE" }),
      });
    });

    it("ignore customer.subscription.deleted sur un autre abonnement que l'abonnement courant", async () => {
      prismaMock.subscription.findFirst.mockResolvedValue(null);
      stripeMocks.constructEvent.mockReturnValue({
        id: "evt_del_old",
        type: "customer.subscription.deleted",
        data: { object: ancienStarterResilie },
      });
      vi.spyOn(console, "warn").mockImplementation(() => {});

      const response = await POST(webhookRequest({ id: "evt_del_old" }));

      expect(response.status).toBe(200);
      expectAucuneEcriture();
    });

    it("répond 500 (Stripe renverra l'événement) si l'abonnement enregistré change pendant le traitement", async () => {
      stripeById({ sub_new: courantPro });
      prismaMock.subscription.updateMany.mockResolvedValue({ count: 0 } as never);
      stripeMocks.constructEvent.mockReturnValue({
        id: "evt_race",
        type: "customer.subscription.updated",
        data: { object: courantPro },
      });
      vi.spyOn(console, "error").mockImplementation(() => {});

      const response = await POST(webhookRequest({ id: "evt_race" }));

      expect(response.status).toBe(500);
    });
  });

  describe("abonnement d'une facture, ancien et nouveau format (A184)", () => {
    beforeEach(() => {
      prismaMock.subscription.findFirst.mockResolvedValue({
        id: "local-sub-1",
        societyId: "soc-1",
        stripeSubscriptionId: "sub_1",
        status: "ACTIVE",
      } as never);
      prismaMock.subscription.findUnique.mockResolvedValue({
        id: "local-sub-1",
        societyId: "soc-1",
        stripeSubscriptionId: "sub_1",
        status: "ACTIVE",
      } as never);
      prismaMock.subscription.updateMany.mockResolvedValue({ count: 1 } as never);
      stripeMocks.retrieveSubscription.mockResolvedValue(stripeSubscription({ status: "past_due" }));
    });

    it("passe l'abonnement en retard quand la facture porte parent.subscription_details.subscription", async () => {
      stripeMocks.constructEvent.mockReturnValue({
        id: "evt_fail_new",
        type: "invoice.payment_failed",
        data: {
          object: {
            id: "in_1",
            parent: { type: "subscription_details", subscription_details: { subscription: "sub_1" } },
          },
        },
      });

      const response = await POST(webhookRequest({ id: "evt_fail_new" }));

      expect(response.status).toBe(200);
      expect(stripeMocks.retrieveSubscription).toHaveBeenCalledWith("sub_1");
      expect(prismaMock.subscription.updateMany).toHaveBeenCalledWith({
        where: { societyId: "soc-1", stripeSubscriptionId: "sub_1" },
        data: expect.objectContaining({ status: "PAST_DUE" }),
      });
    });

    it("ignore l'échec de paiement d'une facture d'un autre abonnement", async () => {
      prismaMock.subscription.findFirst.mockResolvedValue(null);
      stripeMocks.constructEvent.mockReturnValue({
        id: "evt_fail_other",
        type: "invoice.payment_failed",
        data: { object: { parent: { subscription_details: { subscription: { id: "sub_other" } } } } },
      });
      vi.spyOn(console, "warn").mockImplementation(() => {});

      const response = await POST(webhookRequest({ id: "evt_fail_other" }));

      expect(response.status).toBe(200);
      expect(prismaMock.subscription.updateMany).not.toHaveBeenCalled();
      expect(prismaMock.subscription.update).not.toHaveBeenCalled();
    });
  });
});
