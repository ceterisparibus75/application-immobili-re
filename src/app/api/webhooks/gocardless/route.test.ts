import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

vi.mock("@/lib/webhook-rate-limit", () => ({ enforceWebhookRateLimit: vi.fn().mockResolvedValue(null) }));
vi.mock("@/lib/env", () => ({ env: process.env }));

vi.mock("@/lib/gocardless-sepa", async (original) => ({
  ...await original<typeof import("@/lib/gocardless-sepa")>(),
  getPayment: vi.fn(),
}));
vi.mock("@/lib/accounting-automation", () => ({ createCustomerPaymentJournalEntry: vi.fn().mockResolvedValue("entry") }));
import { getPayment } from "@/lib/gocardless-sepa";
import { createCustomerPaymentJournalEntry } from "@/lib/accounting-automation";
import { POST } from "./route";

const WEBHOOK_SECRET = "gc_webhook_secret";

function sign(rawBody: string) {
  return createHmac("sha256", WEBHOOK_SECRET).update(Buffer.from(rawBody)).digest("hex");
}

function webhookRequest(payload: unknown, signature?: string) {
  const rawBody = JSON.stringify(payload, (key, value) => key === "events" ? value.map((event: object) => ({ id: "EV", created_at: new Date().toISOString(), ...event })) : value);
  return new Request("http://localhost/api/webhooks/gocardless", {
    method: "POST",
    body: rawBody,
    headers: { "webhook-signature": signature ?? sign(rawBody) },
  }) as never;
}

const invoice = {
  id: "invoice-1", societyId: "soc-1", tenantId: "t", invoiceType: "APPEL_LOYER",
  invoiceNumber: "FAC-2026-0001", sepaPaymentId: "PM0001", sepaStatus: "SUBMITTED",
  totalTTC: 1000, status: "ENVOYEE", payments: [], creditNotes: [], dueDate: new Date("2026-01-01"),
};
const remote = {
  id: "PM0001", currency: "EUR", amount: 100000, status: "confirmed",
  charge_date: "2026-01-02", links: { mandate: "MD0001" },
};
function deliver(action: string) {
  return POST(webhookRequest({ events: [{ id: "EV", resource_type: "payments", action, links: { payment: "PM0001" } }] }));
}

describe("POST /api/webhooks/gocardless", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.verificationToken.createMany.mockResolvedValue({ count: 1 });
    process.env.GOCARDLESS_PAYMENTS_WEBHOOK_SECRET = WEBHOOK_SECRET;
    prismaMock.sepaMandate.findFirst.mockResolvedValue(null);
    prismaMock.sepaMandate.update.mockResolvedValue({} as never);
    vi.mocked(getPayment).mockResolvedValue(remote);
    prismaMock.invoice.findFirst.mockResolvedValue(invoice as never);
    prismaMock.invoice.findUnique.mockResolvedValue(invoice as never);
    prismaMock.payment.create.mockResolvedValue({ id: "p" } as never);
    prismaMock.$queryRaw.mockResolvedValue([]);
    prismaMock.sepaMandate.findFirst.mockResolvedValue({ id: "m" } as never);
    prismaMock.invoice.update.mockResolvedValue({} as never);
    prismaMock.society.findUnique.mockResolvedValue(null);
    prismaMock.notification.create.mockResolvedValue({} as never);
  });

  it("retourne 500 si le secret webhook n'est pas configure", async () => {
    delete process.env.GOCARDLESS_PAYMENTS_WEBHOOK_SECRET;

    const response = await POST(webhookRequest({ events: [] }, "signature"));
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body).toEqual({ error: "Webhook secret manquant" });
  });

  it("retourne 401 si la signature est invalide", async () => {
    const response = await POST(webhookRequest({ events: [] }, "bad-signature"));
    const body = await response.json();

    expect(response.status).toBe(401);
    expect(body).toEqual({ error: "Signature invalide" });
  });

  it("met a jour le statut d'un mandat SEPA", async () => {
    prismaMock.sepaMandate.findFirst.mockResolvedValue({
      id: "mandate-1",
      gocardlessId: "MD0001",
      status: "SUBMITTED",
    } as never);

    const response = await POST(
      webhookRequest({
        events: [
          {
            id: "EV001",
            resource_type: "mandates",
            action: "active",
            links: { mandate: "MD0001" },
          },
        ],
      })
    );

    expect(response.status).toBe(200);
    expect(prismaMock.sepaMandate.update).toHaveBeenCalledWith({
      where: { id: "mandate-1" },
      data: { status: "ACTIVE" },
    });
  });

  it("reprend le même paiement si la facture est rattachée après la livraison", async () => {
    prismaMock.invoice.findFirst.mockResolvedValueOnce(null);
    expect((await deliver("confirmed")).status).toBe(503);
    expect(prismaMock.verificationToken.deleteMany).toHaveBeenCalledOnce();
    expect(prismaMock.verificationToken.update).not.toHaveBeenCalled();
    expect((await deliver("confirmed")).status).toBe(200);
    expect(prismaMock.payment.create).toHaveBeenCalledOnce();
  });

  it("confirme un paiement SEPA, marque la facture payee et notifie le gestionnaire", async () => {
    prismaMock.society.findUnique.mockResolvedValue({
      userSocieties: [{ userId: "user-1" }],
    } as never);

    const response = await POST(
      webhookRequest({
        events: [
          {
            id: "EV002",
            resource_type: "payments",
            action: "confirmed",
            links: { payment: "PM0001" },
          },
        ],
      })
    );

    expect(response.status).toBe(200);
    expect(prismaMock.invoice.update).toHaveBeenCalledWith({
      where: { id: "invoice-1" },
      data: { sepaStatus: "CONFIRMED", status: "PAYE" },
    });
    expect(prismaMock.notification.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: "user-1",
        societyId: "soc-1",
        type: "PAYMENT_RECEIVED",
        link: "/facturation/invoice-1",
      }),
    });
  });

  it("n’enregistre que 300 € sur une facture de 1 000 €", async () => {
    vi.mocked(getPayment).mockResolvedValue({ ...remote, amount: 30000 });
    await deliver("confirmed");
    expect(prismaMock.invoice.update.mock.calls[0][0].data.status).toBe("PARTIELLEMENT_PAYE");
    expect(prismaMock.payment.create.mock.calls[0][0].data).toMatchObject({ amount: 300, method: "SEPA", reference: "GC:PM0001" });
    expect(createCustomerPaymentJournalEntry).toHaveBeenCalledTimes(1);
  });

  it("tient compte des avoirs et des paiements antérieurs", async () => {
    prismaMock.invoice.findUnique.mockResolvedValue({
      ...invoice, payments: [{ amount: 300 }], creditNotes: [{ totalTTC: -200, status: "PAYE" }],
    } as never);
    vi.mocked(getPayment).mockResolvedValue({ ...remote, amount: 50000 });
    await deliver("confirmed");
    expect(prismaMock.invoice.update.mock.calls[0][0].data.status).toBe("PAYE");
  });

  it("ne recrée aucun paiement lors de paid_out ou d’une confirmation tardive", async () => {
    const settled = { ...invoice, status: "PAYE", payments: [{ amount: 1000, method: "SEPA", reference: "GC:PM0001" }] };
    prismaMock.invoice.findUnique.mockResolvedValueOnce({ ...settled, sepaStatus: "CONFIRMED" } as never)
      .mockResolvedValueOnce({ ...settled, sepaStatus: "PAID_OUT" } as never);
    await deliver("paid_out");
    await deliver("confirmed");
    expect(prismaMock.payment.create).not.toHaveBeenCalled();
    expect(prismaMock.invoice.update).toHaveBeenCalledTimes(1);
    expect(prismaMock.invoice.update.mock.calls[0][0].data.sepaStatus).toBe("PAID_OUT");
    expect(prismaMock.notification.create).not.toHaveBeenCalled();
  });

  it("contre-passe une seule fois après rejet et conserve les autres paiements", async () => {
    const payments = [{ amount: 300, reference: "vir" }, { amount: 700, method: "SEPA", reference: "GC:PM0001" }];
    prismaMock.invoice.findUnique.mockResolvedValueOnce({ ...invoice, payments, status: "PAYE" } as never)
      .mockResolvedValueOnce({ ...invoice, payments: [...payments, { amount: -700, method: "SEPA", reference: "GC-REV:PM0001" }] } as never);
    await deliver("charged_back");
    await deliver("charged_back");
    expect(prismaMock.payment.create).toHaveBeenCalledTimes(1);
    expect(prismaMock.payment.create.mock.calls[0][0].data).toMatchObject({ amount: -700, method: "SEPA", reference: "GC-REV:PM0001" });
    expect(prismaMock.invoice.update.mock.calls[0][0].data.status).toBe("PARTIELLEMENT_PAYE");
  });

  it("ignore les événements sans identifiant", async () => {
    await POST(webhookRequest({ events: [{ resource_type: "payments", action: "confirmed", links: {} }] }));
    expect(prismaMock.invoice.findFirst).not.toHaveBeenCalled();
    expect(prismaMock.invoice.update).not.toHaveBeenCalled();
  });

  it("refuse un montant non vérifiable sans modifier le solde", async () => {
    vi.mocked(getPayment).mockResolvedValue({ ...remote, currency: "GBP" });
    expect((await deliver("confirmed")).status).toBe(500);
    expect(prismaMock.payment.create).not.toHaveBeenCalled();
    expect(prismaMock.invoice.update).not.toHaveBeenCalled();
  });
});
