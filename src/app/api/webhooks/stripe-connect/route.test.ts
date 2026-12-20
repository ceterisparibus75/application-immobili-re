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
    prismaMock.$queryRaw.mockResolvedValue([] as never);
    prismaMock.tenantBalanceAdjustment.findMany.mockResolvedValue([] as never);
  });

  it("solde la facture lorsque la carte couvre le reste après avoir et virement", async () => {
    mockInvoice({
      totalTTC: 1000, payments: [{ amount: 300, reference: "vir" }],
      creditNotes: [{ invoiceType: "AVOIR", status: "PAYE", totalTTC: -200 }],
    });
    constructEvent.mockReturnValue(checkoutEvent("acct_bailleur", { amount_total: 50000 }));
    await POST(webhookRequest());
    expect(prismaMock.invoice.update.mock.calls[0][0].data.status).toBe("PAYE");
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

  it("A06 — enregistre un paiement supérieur au reste dû après avoir : plafonné, excédent au crédit du locataire", async () => {
    // Lien de paiement de 600 € ouvert, puis avoir de 200 € émis : reste dû 400 €.
    mockInvoice({
      totalTTC: 600, tenantId: "ten-1", leaseId: "lease-1", invoiceNumber: "FAC-1",
      creditNotes: [{ invoiceType: "AVOIR", status: "VALIDEE", totalTTC: -200 }],
    });
    prismaMock.tenantBalanceAdjustment.findFirst.mockResolvedValue(null);
    prismaMock.tenantBalanceAdjustment.create.mockResolvedValue({} as never);
    prismaMock.userSociety.findMany.mockResolvedValue([] as never);
    constructEvent.mockReturnValue(checkoutEvent("acct_bailleur", { amount_total: 60000 }));
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const res = await POST(webhookRequest());

    expect(res.status).toBe(200);
    expect(prismaMock.payment.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ amount: 400, reference: "cs_1" }) })
    );
    expect(prismaMock.invoice.update.mock.calls[0][0].data.status).toBe("PAYE");
    expect(prismaMock.tenantBalanceAdjustment.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ tenantId: "ten-1", amount: -200, reference: "cs_1", source: "STRIPE_TROP_PERCU" }),
      })
    );
    errors.mockRestore();
  });

  it("A06 — reste dû nul : tout l'encaissement est porté au crédit, aucun paiement fictif", async () => {
    mockInvoice({ payments: [{ amount: 1200, reference: "vir" }], tenantId: "ten-1" });
    prismaMock.tenantBalanceAdjustment.findFirst.mockResolvedValue(null);
    prismaMock.tenantBalanceAdjustment.create.mockResolvedValue({} as never);
    prismaMock.userSociety.findMany.mockResolvedValue([] as never);
    constructEvent.mockReturnValue(checkoutEvent("acct_bailleur", { amount_total: 120000 }));
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);

    await POST(webhookRequest());

    expect(prismaMock.payment.create).not.toHaveBeenCalled();
    expect(prismaMock.tenantBalanceAdjustment.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ amount: -1200 }) })
    );
    errors.mockRestore();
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

  it("verrouille la facture dans la transaction avant de contrôler le reste dû", async () => {
    mockInvoice();
    constructEvent.mockReturnValue(checkoutEvent("acct_bailleur"));

    await POST(webhookRequest());

    expect(prismaMock.$transaction).toHaveBeenCalledWith(expect.any(Function));
    const lockSql = (prismaMock.$queryRaw.mock.calls[0]?.[0] as unknown as string[]).join("?");
    expect(lockSql).toContain("FOR UPDATE");
    expect(prismaMock.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      prismaMock.invoice.findUnique.mock.invocationCallOrder[0]
    );
  });

  it("n'enregistre pas deux fois la même session (livraison répétée)", async () => {
    mockInvoice({ payments: [{ amount: 500, reference: "cs_1" }] });
    constructEvent.mockReturnValue(checkoutEvent("acct_bailleur", { amount_total: 50000 }));

    const res = await POST(webhookRequest());

    expect(res.status).toBe(200);
    expect(prismaMock.payment.create).not.toHaveBeenCalled();
    expect(prismaMock.invoice.update).not.toHaveBeenCalled();
  });

  it("A299 — session déjà enregistrée en trop-perçu : rien n'est réimputé, même facture rouverte", async () => {
    mockInvoice({ tenantId: "ten-1", payments: [{ amount: 1000, reference: "GC:PM1" }, { amount: -1000, reference: "GC-REV:PM1" }] });
    prismaMock.tenantBalanceAdjustment.findMany.mockResolvedValue([
      { reference: "cs_1", notes: "excédent porté au crédit" },
    ] as never);
    constructEvent.mockReturnValue(checkoutEvent("acct_bailleur", { amount_total: 100000 }));

    const res = await POST(webhookRequest());

    expect(res.status).toBe(200);
    expect(prismaMock.payment.create).not.toHaveBeenCalled();
    expect(prismaMock.invoice.update).not.toHaveBeenCalled();
    expect(prismaMock.tenantBalanceAdjustment.create).not.toHaveBeenCalled();
  });

  it("A299 — reconnaît le paiement Stripe (payment_intent) noté sur un paiement existant", async () => {
    mockInvoice({ payments: [{ amount: 1200, method: "carte", reference: "cs_autre", notes: "Paiement en ligne Stripe — session cs_autre, paiement pi_123" }] });
    constructEvent.mockReturnValue(checkoutEvent("acct_bailleur", { id: "cs_nouvelle", payment_intent: "pi_123" }));

    await POST(webhookRequest());

    expect(prismaMock.payment.create).not.toHaveBeenCalled();
    expect(prismaMock.tenantBalanceAdjustment.create).not.toHaveBeenCalled();
  });

  it("revue A299 — une note manuelle citant la session ne bloque pas l'enregistrement", async () => {
    mockInvoice({ payments: [{ amount: 10, method: "virement", reference: "VIR", notes: "relance envoyée, lien cs_1 ouvert" }] });
    constructEvent.mockReturnValue(checkoutEvent("acct_bailleur", { amount_total: 50000 }));
    await POST(webhookRequest());
    expect(prismaMock.payment.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ amount: 500, reference: "cs_1" }) })
    );
  });

  it("revue A299 — journalise chaque livraison ignorée car déjà enregistrée, avec la session", async () => {
    mockInvoice({ payments: [{ amount: 500, method: "carte", reference: "cs_1" }] });
    constructEvent.mockReturnValue(checkoutEvent("acct_bailleur", { amount_total: 50000 }));
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await POST(webhookRequest());
    expect(errors.mock.calls.flat().join(" ")).toMatch(/déjà enregistrée.*cs_1/);
    errors.mockRestore();
  });

  it("revue A299 — cherche les reprises de la session dans toute la société", async () => {
    mockInvoice({ tenantId: "ten-1" });
    constructEvent.mockReturnValue(checkoutEvent("acct_bailleur"));
    await POST(webhookRequest());
    const where = prismaMock.tenantBalanceAdjustment.findMany.mock.calls[0][0]?.where as Record<string, unknown>;
    expect(where.societyId).toBe("soc-1");
    expect(where).not.toHaveProperty("tenantId");
  });

  it.each(["BROUILLON", "ANNULEE", "IRRECOUVRABLE"])(
    "revue A299 — facture %s payée par un ancien lien : statut inchangé, tout au crédit avec notification",
    async (status) => {
      mockInvoice({ status, tenantId: "ten-1", invoiceType: "APPEL_LOYER" });
      prismaMock.userSociety.findMany.mockResolvedValue([{ userId: "u1" }] as never);
      constructEvent.mockReturnValue(checkoutEvent("acct_bailleur"));
      const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
      await POST(webhookRequest());
      expect(prismaMock.payment.create).not.toHaveBeenCalled();
      expect(prismaMock.invoice.update).not.toHaveBeenCalled();
      expect(prismaMock.tenantBalanceAdjustment.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ amount: -1200, source: "STRIPE_TROP_PERCU" }) })
      );
      expect(prismaMock.notification.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ message: expect.stringContaining("la facture est inchangée") }) })
      );
      errors.mockRestore();
    }
  );

  it("revue A299 — facture en litige payée en partie : reste LITIGIEUX", async () => {
    mockInvoice({ status: "LITIGIEUX" });
    constructEvent.mockReturnValue(checkoutEvent("acct_bailleur", { amount_total: 40000 }));
    await POST(webhookRequest());
    expect(prismaMock.invoice.update.mock.calls[0][0].data.status).toBe("LITIGIEUX");
  });

  it("revue A299 — une panne d'envoi des webhooks sortants n'empêche pas la réponse 200", async () => {
    const events = await import("@/lib/webhooks/business-events");
    const spy = vi.spyOn(events, "emitPaymentOutcome").mockRejectedValueOnce(new Error("panne"));
    mockInvoice();
    constructEvent.mockReturnValue(checkoutEvent("acct_bailleur"));
    const res = await POST(webhookRequest());
    expect(res.status).toBe(200);
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it("accepte une seconde session partielle d'une facture déjà payée en partie en ligne", async () => {
    mockInvoice({
      stripePaymentPaidAt: new Date("2026-12-01"),
      status: "PARTIELLEMENT_PAYE",
      payments: [{ amount: 500, reference: "cs_premier" }],
    });
    constructEvent.mockReturnValue(checkoutEvent("acct_bailleur", { id: "cs_second", amount_total: 70000 }));

    await POST(webhookRequest());

    expect(prismaMock.payment.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ amount: 700, reference: "cs_second" }) })
    );
    expect(prismaMock.invoice.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "PAYE" }) })
    );
  });

  it("refuse la seconde livraison concurrente quand la première a soldé la facture", async () => {
    // Après le verrou, la facture relue contient déjà le paiement de l'autre session.
    mockInvoice({ payments: [{ amount: 1200, reference: "cs_autre" }] });
    constructEvent.mockReturnValue(checkoutEvent("acct_bailleur", { id: "cs_concurrente" }));

    await POST(webhookRequest());

    expect(prismaMock.payment.create).not.toHaveBeenCalled();
  });
});

describe("POST /api/webhooks/stripe-connect — account.application.deauthorized", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.STRIPE_CONNECT_WEBHOOK_SECRET = "whsec_test";
  });

  it("confirme la déconnexion distante même si la société est déjà détachée", async () => {
    prismaMock.society.findFirst.mockResolvedValue(null);
    constructEvent.mockReturnValue({ type: "account.application.deauthorized", account: "acct_bailleur", data: { object: {} } });
    expect((await POST(webhookRequest())).status).toBe(200);
    expect(prismaMock.stripeFollowUp.updateMany).toHaveBeenCalledWith({
      where:{disconnectId:"acct_bailleur",connected:false},data:{disconnectId:null}
    });
    expect(prismaMock.invoice.updateMany).not.toHaveBeenCalled();
  });

  it("revue A299 — oublie les sessions mémorisées des factures de la société", async () => {
    prismaMock.society.findFirst.mockResolvedValue({ id: "soc-1" } as never);
    constructEvent.mockReturnValue({ type: "account.application.deauthorized", account: "acct_bailleur", data: { object: {} } });
    const res = await POST(webhookRequest());
    expect(res.status).toBe(200);
    expect(prismaMock.invoice.updateMany).toHaveBeenCalledWith({
      where: { societyId: "soc-1", stripeCheckoutSessionId: { not: null } },
      data: { stripeCheckoutSessionId: null, stripePaymentUrl: null },
    });
  });
});
