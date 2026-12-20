import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const { getStripe } = vi.hoisted(() => ({
  getStripe: vi.fn(),
}));

vi.mock("@/lib/stripe", () => ({
  getStripe,
  planIdFromPriceId: (priceId: string) => (priceId.includes("pro") ? "PRO" : null),
}));
vi.mock("@/lib/env", () => ({ env: process.env }));

import { GET } from "./route";

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-04-26T06:30:00.000Z"));
  process.env.CRON_SECRET = "cron-secret";
  delete process.env.STRIPE_SECRET_KEY;
  prismaMock.subscription.updateMany.mockResolvedValue({ count: 0 } as never);
  prismaMock.subscription.findMany.mockResolvedValue([]);
});

describe("GET /api/cron/sync-subscriptions", () => {
  it("retourne 401 si CRON_SECRET non configuré ou header manquant", async () => {
    delete process.env.CRON_SECRET;
    const response = await GET(new Request("http://localhost/api/cron/sync-subscriptions") as never);
    expect(response.status).toBe(401);
    process.env.CRON_SECRET = "cron-secret";
  });

  it("retourne 401 si Authorization incorrect", async () => {
    const response = await GET(
      new Request("http://localhost/api/cron/sync-subscriptions", {
        headers: { Authorization: "Bearer wrong" },
      }) as never
    );
    expect(response.status).toBe(401);
  });

  it("expire les essais gratuits dépassés et retourne le compte", async () => {
    prismaMock.subscription.updateMany.mockResolvedValue({ count: 2 } as never);

    const response = await GET(
      new Request("http://localhost/api/cron/sync-subscriptions", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body).toEqual({ success: true, outcome: "success", expiredTrials: 2, stripeUpdated: 0, stripeFailed: 0, doubleBillingReported: 0 });
    expect(prismaMock.subscription.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: "TRIALING", stripeCustomerId: null }),
        data: { status: "CANCELED" },
      })
    );
  });

  it("synchronise les abonnements Stripe si STRIPE_SECRET_KEY est configuré", async () => {
    process.env.STRIPE_SECRET_KEY = "sk_test_xxx";
    prismaMock.subscription.updateMany.mockResolvedValue({ count: 1 } as never);
    prismaMock.subscription.findMany.mockResolvedValue([
      {
        id: "sub-1",
        societyId: "soc-1",
        stripeSubscriptionId: "sub_stripe_1",
        planId: "STARTER",
        status: "TRIALING",
        stripePriceId: null,
        currentPeriodEnd: null,
        trialEnd: new Date("2026-04-20T00:00:00.000Z"),
        cancelAt: null,
      },
    ] as never);
    const mockStripe = {
      subscriptions: { retrieve: vi.fn().mockResolvedValue({ status: "active", trial_end: null }) },
    };
    getStripe.mockReturnValue(mockStripe);

    const response = await GET(
      new Request("http://localhost/api/cron/sync-subscriptions", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    const body = await response.json();
    expect(body.stripeUpdated).toBe(1);
    expect(prismaMock.subscription.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "sub-1", stripeSubscriptionId: "sub_stripe_1", status:"TRIALING", cancelAt:null },
        data: expect.objectContaining({ status: "ACTIVE" }),
      })
    );
    delete process.env.STRIPE_SECRET_KEY;
  });

  it("A308 : rattrape les dates d'un abonnement actif quand un webhook a été manqué", async () => {
    process.env.STRIPE_SECRET_KEY = "sk_test_xxx";
    prismaMock.subscription.updateMany.mockResolvedValue({ count: 1 } as never);
    prismaMock.subscription.findMany.mockResolvedValue([
      {
        id: "sub-1",
        societyId: "soc-1",
        stripeSubscriptionId: "sub_stripe_1",
        planId: "PRO",
        status: "ACTIVE",
        stripePriceId: "price_pro",
        currentPeriodEnd: new Date("2026-12-01T00:00:00.000Z"),
        trialEnd: null,
        cancelAt: null,
      },
    ] as never);
    const jan = Math.floor(new Date("2027-01-01T00:00:00.000Z").getTime() / 1000);
    getStripe.mockReturnValue({
      subscriptions: {
        retrieve: vi.fn().mockResolvedValue({
          status: "active",
          items: { data: [{ price: { id: "price_pro" }, current_period_end: jan }] },
          metadata: {},
          trial_end: null,
          cancel_at: jan,
        }),
      },
    });

    const response = await GET(
      new Request("http://localhost/api/cron/sync-subscriptions", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    const body = await response.json();
    expect(body.stripeUpdated).toBe(1);
    // Abonnements vivants relus, les plus anciennement vérifiés d'abord, par lot borné.
    expect(prismaMock.subscription.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          stripeSubscriptionId: { not: null },
          society: { isDemo: false },
          OR: [
            { status: { not: "CANCELED" } },
            expect.objectContaining({ status: "CANCELED" }),
          ],
        }),
        orderBy: { updatedAt: "asc" },
        take: expect.any(Number),
      })
    );
    // Écriture conditionnelle : l'abonnement courant n'a pas changé entre-temps.
    expect(prismaMock.subscription.updateMany).toHaveBeenCalledWith({
      where: { id: "sub-1", stripeSubscriptionId: "sub_stripe_1", status:"ACTIVE", cancelAt:null },
      data: expect.objectContaining({
        currentPeriodEnd: new Date("2027-01-01T00:00:00.000Z"),
        cancelAt: new Date("2027-01-01T00:00:00.000Z"),
        status: "ACTIVE",
        planId: "PRO",
      }),
    });
    delete process.env.STRIPE_SECRET_KEY;
  });

  it("relecture adverse : une ligne CANCELED récente encore facturée chez Stripe est rattrapée", async () => {
    process.env.STRIPE_SECRET_KEY = "sk_test_xxx";
    prismaMock.subscription.updateMany.mockResolvedValue({ count: 1 } as never);
    prismaMock.subscription.findMany.mockResolvedValue([
      {
        id: "sub-1", societyId: "soc-1", stripeSubscriptionId: "sub_stripe_1", planId: "PRO", status: "CANCELED",
        stripePriceId: "price_pro", currentPeriodEnd: new Date("2026-04-20T00:00:00.000Z"), trialEnd: null, cancelAt: null,
      },
    ] as never);
    getStripe.mockReturnValue({
      subscriptions: {
        retrieve: vi.fn().mockResolvedValue({ status: "active", items: { data: [{ price: { id: "price_pro" } }] }, trial_end: null, cancel_at: null }),
      },
    });
    const response = await GET(
      new Request("http://localhost/api/cron/sync-subscriptions", { headers: { Authorization: "Bearer cron-secret" } }) as never
    );
    const body = await response.json();
    expect(body.stripeUpdated).toBe(1);
    expect(prismaMock.subscription.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "sub-1", stripeSubscriptionId: "sub_stripe_1", status:"CANCELED", cancelAt:null },
      data: expect.objectContaining({ status: "ACTIVE" }),
    }));
    delete process.env.STRIPE_SECRET_KEY;
  });

  it("abonnement inconnu chez Stripe : statut seul passé à CANCELED ; autre erreur : tentative datée", async () => {
    process.env.STRIPE_SECRET_KEY = "sk_test_xxx";
    prismaMock.subscription.updateMany.mockResolvedValue({ count: 1 } as never);
    prismaMock.subscription.findMany.mockResolvedValue([
      { id: "sub-1", societyId: "soc-1", stripeSubscriptionId: "sub_absent", planId: "PRO", status: "ACTIVE", stripePriceId: null, currentPeriodEnd: null, trialEnd: null, cancelAt: null },
      { id: "sub-2", societyId: "soc-2", stripeSubscriptionId: "sub_panne", planId: "PRO", status: "ACTIVE", stripePriceId: null, currentPeriodEnd: null, trialEnd: null, cancelAt: null },
    ] as never);
    const retrieve = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error("No such subscription"), { code: "resource_missing" }))
      .mockRejectedValueOnce(new Error("Stripe 503"));
    getStripe.mockReturnValue({ subscriptions: { retrieve } });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await GET(
      new Request("http://localhost/api/cron/sync-subscriptions", { headers: { Authorization: "Bearer cron-secret" } }) as never
    );
    const body = await response.json();
    expect(body.stripeFailed).toBe(1);
    expect(prismaMock.subscription.updateMany).toHaveBeenCalledWith({
      where: { id: "sub-1", stripeSubscriptionId: "sub_absent", status:"ACTIVE", cancelAt:null, NOT: { status: "CANCELED" } },
      data: { status: "CANCELED" },
    });
    expect(prismaMock.subscription.updateMany).toHaveBeenCalledWith({
      where: { id: "sub-2", stripeSubscriptionId:"sub_panne",status:"ACTIVE",cancelAt:null },
      data: { updatedAt: expect.any(Date) },
    });
    delete process.env.STRIPE_SECRET_KEY;
  });

  it("durée maximale portée à 300 s", async () => {
    const route = await import("./route");
    expect(route.maxDuration).toBe(300);
  });

  it("ne synchronise pas Stripe si STRIPE_SECRET_KEY absent", async () => {
    await GET(
      new Request("http://localhost/api/cron/sync-subscriptions", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    expect(getStripe).not.toHaveBeenCalled();
  });

  it("retourne 500 si la BDD échoue", async () => {
    prismaMock.subscription.updateMany.mockRejectedValue(new Error("DB error"));
    const response = await GET(
      new Request("http://localhost/api/cron/sync-subscriptions", {
        headers: { Authorization: "Bearer cron-secret" },
      }) as never
    );
    expect(response.status).toBe(500);
  });
});

it("T06 signale un échec de résiliation locale", async () => {
  process.env.STRIPE_SECRET_KEY = "sk_test_xxx";
  prismaMock.subscription.updateMany
    .mockResolvedValueOnce({ count: 0 })
    .mockRejectedValueOnce(new Error("incident écriture"));
  prismaMock.subscription.findMany.mockResolvedValue([
    { id: "s1", societyId: "s", stripeSubscriptionId: "sub_absent", status: "ACTIVE", planId: "PRO" },
  ] as never);
  getStripe.mockReturnValue({
    subscriptions: {
      retrieve: vi.fn().mockRejectedValue(Object.assign(new Error("absent"), { code: "resource_missing" })),
    },
  });
  const res = await GET(
    new Request("http://localhost/api/cron/sync-subscriptions", {
      headers: { Authorization: "Bearer cron-secret" },
    }) as never,
  );
  const body = await res.json();
  expect(prismaMock.subscription.updateMany).toHaveBeenCalledTimes(2);
  expect(body).toMatchObject({ success: false, stripeUpdated: 0, stripeFailed: 1 });
  expect(res.status).toBe(207);
});

it("T06 — une résiliation déjà enregistrée quitte la tête du lot", async () => {
  process.env.STRIPE_SECRET_KEY = "sk_test_xxx";
  prismaMock.subscription.findMany.mockResolvedValue([
    { id: "s1", societyId: "s", stripeSubscriptionId: "sub_absent", status: "CANCELED", planId: "PRO" },
  ] as never);
  getStripe.mockReturnValue({
    subscriptions: { retrieve: vi.fn().mockRejectedValue(Object.assign(new Error("absent"), { code: "resource_missing" })) },
  });
  const result = await GET(new Request("http://localhost/api/cron/sync-subscriptions", {
    headers: { Authorization: "Bearer cron-secret" },
  }) as never);
  expect(result.status).toBe(200);
  expect(prismaMock.subscription.updateMany).toHaveBeenLastCalledWith({
    where: { id: "s1", stripeSubscriptionId: "sub_absent", status: "CANCELED" },
    data: { updatedAt: expect.any(Date) },
  });
});

it("T19 préserve la résiliation reçue pendant la lecture du même abonnement", async () => {
  process.env.STRIPE_SECRET_KEY = "sk_test_xxx";
  const updatedAt = new Date("2026-04-25T10:00:00Z");
  const sub = { id:"s1", societyId:"s", stripeSubscriptionId:"sub_same", status:"ACTIVE",
    planId:"PRO", updatedAt, cancelAt:null, trialEnd:null, currentPeriodEnd:null, stripePriceId:null };
  prismaMock.subscription.findMany.mockResolvedValue([sub] as never);
  const current = { ...sub };
  getStripe.mockReturnValue({subscriptions:{retrieve:async () => {
    current.status = "CANCELED";
    current.updatedAt = new Date(+updatedAt+1000);
    return {status:"active",trial_end:null};
  }}});
  prismaMock.subscription.updateMany.mockImplementation((({where, data}: {where:Partial<typeof sub>,data:Partial<typeof sub>})=>{
    if (where.id !== sub.id || Object.entries(where).some(([k,v])=>current[k as keyof typeof sub] !== v)) return Promise.resolve({count:0});
    Object.assign(current,data);
    return Promise.resolve({count:1});
  }) as never);
  const res = await GET(new Request("http://localhost/api/cron/sync-subscriptions", {
    headers:{Authorization:"Bearer cron-secret"}
  }) as never);
  expect(res.status).toBe(200);
  expect(current.status).toBe("CANCELED");
  expect(prismaMock.subscription.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
    where:{id:"s1",stripeSubscriptionId:"sub_same",updatedAt,status:"ACTIVE",cancelAt:null}
  }));
});
