// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

vi.mock("@/lib/env", () => ({ env: process.env }));

const { constructEvent } = vi.hoisted(() => ({ constructEvent: vi.fn() }));

vi.mock("@/lib/stripe", () => ({
  getStripe: vi.fn(() => ({ webhooks: { constructEvent } })),
}));
vi.mock("@/lib/webhook-rate-limit", () => ({
  enforceWebhookRateLimit: vi.fn().mockResolvedValue(null),
}));

import { POST } from "./route";

function webhookRequest() {
  return new Request("http://localhost/api/webhooks/stripe-connect", {
    method: "POST",
    body: "{}",
    headers: { "stripe-signature": "sig_test" },
  }) as never;
}

function checkoutEvent(account: string | undefined, session: Record<string, unknown> = {}) {
  return {
    type: "checkout.session.completed",
    account,
    data: {
      object: {
        id: "cs_1",
        metadata: { mygestia_invoice_id: "inv-1" },
        payment_status: "paid",
        currency: "eur",
        amount_total: 120000,
        ...session,
      },
    },
  };
}

function mockInvoice(overrides: Record<string, unknown> = {}) {
  prismaMock.invoice.findUnique.mockResolvedValue({
    id: "inv-1",
    societyId: "soc-1",
    totalTTC: 1200,
    status: "ENVOYEE",
    stripePaymentPaidAt: null,
    payments: [],
    society: { stripeConnectId: "acct_bailleur" },
    ...overrides,
  } as never);
}

describe("POST /api/webhooks/stripe-connect — checkout.session.completed", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.STRIPE_CONNECT_WEBHOOK_SECRET = "whsec_test";
    prismaMock.payment.create.mockResolvedValue({} as never);
    prismaMock.invoice.update.mockResolvedValue({} as never);
  });

  it("enregistre le paiement quand le compte et le montant correspondent", async () => {
    mockInvoice();
    constructEvent.mockReturnValue(checkoutEvent("acct_bailleur"));

    const res = await POST(webhookRequest());

    expect(res.status).toBe(200);
    expect(prismaMock.payment.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ invoiceId: "inv-1", amount: 1200 }) })
    );
    expect(prismaMock.invoice.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "PAYE" }) })
    );
  });

  it("ignore un événement émis par le compte connecté d'une autre société", async () => {
    mockInvoice();
    constructEvent.mockReturnValue(checkoutEvent("acct_attaquant"));

    const res = await POST(webhookRequest());

    expect(res.status).toBe(200);
    expect(prismaMock.payment.create).not.toHaveBeenCalled();
    expect(prismaMock.invoice.update).not.toHaveBeenCalled();
  });

  it("ignore un événement sans compte connecté", async () => {
    mockInvoice();
    constructEvent.mockReturnValue(checkoutEvent(undefined));

    await POST(webhookRequest());

    expect(prismaMock.invoice.findUnique).not.toHaveBeenCalled();
    expect(prismaMock.payment.create).not.toHaveBeenCalled();
  });

  it("ignore un montant supérieur au reste dû", async () => {
    mockInvoice({ payments: [{ amount: 1000 }] });
    constructEvent.mockReturnValue(checkoutEvent("acct_bailleur", { amount_total: 120000 }));

    await POST(webhookRequest());

    expect(prismaMock.payment.create).not.toHaveBeenCalled();
    expect(prismaMock.invoice.update).not.toHaveBeenCalled();
  });

  it("ignore un montant nul", async () => {
    mockInvoice();
    constructEvent.mockReturnValue(checkoutEvent("acct_bailleur", { amount_total: 0 }));

    await POST(webhookRequest());

    expect(prismaMock.payment.create).not.toHaveBeenCalled();
  });

  it("ignore une session non payée ou dans une autre devise", async () => {
    mockInvoice();
    constructEvent.mockReturnValue(checkoutEvent("acct_bailleur", { payment_status: "unpaid" }));
    await POST(webhookRequest());

    constructEvent.mockReturnValue(checkoutEvent("acct_bailleur", { currency: "usd" }));
    await POST(webhookRequest());

    expect(prismaMock.payment.create).not.toHaveBeenCalled();
  });

  it("marque PARTIELLEMENT_PAYE un paiement partiel cohérent", async () => {
    mockInvoice();
    constructEvent.mockReturnValue(checkoutEvent("acct_bailleur", { amount_total: 50000 }));

    await POST(webhookRequest());

    expect(prismaMock.invoice.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "PARTIELLEMENT_PAYE" }) })
    );
  });
});
