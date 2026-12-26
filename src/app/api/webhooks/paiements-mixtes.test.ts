// @vitest-environment node
/**
 * Scénarios d'encaissements mixtes SEPA (GoCardless) + carte (Stripe Connect)
 * — audit A299, A301 (16/12/2026).
 *
 * Les deux routes de webhook réelles écrivent dans une base en mémoire ; le
 * solde du compte locataire est calculé par `computeTenantBalances` (la règle
 * réelle). `$transaction` est sérialisé pour reproduire le verrou de ligne
 * `SELECT … FOR UPDATE` posé sur la facture. Aucun appel Stripe ni GoCardless :
 * la signature Stripe et la lecture du paiement GoCardless sont simulées.
 */
import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

vi.mock("@/lib/env", () => ({ env: process.env }));
vi.mock("@/lib/webhook-rate-limit", () => ({ enforceWebhookRateLimit: vi.fn().mockResolvedValue(null) }));
const { constructEvent, sessions } = vi.hoisted(() => ({
  constructEvent: vi.fn(),
  sessions: { create: vi.fn(), retrieve: vi.fn(), expire: vi.fn() },
}));
vi.mock("@/lib/stripe", () => ({ getStripe: vi.fn(() => ({ webhooks: { constructEvent }, checkout: { sessions } })) }));
vi.mock("@/lib/action-society", () => ({
  requireSocietyActionContext: async () => ({ userId: "gestionnaire" }), UnauthenticatedActionError: class extends Error {},
}));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/gocardless-sepa", async (original) => ({
  ...await original<typeof import("@/lib/gocardless-sepa")>(),
  getPayment: vi.fn(),
}));
vi.mock("@/lib/accounting-automation", () => ({ createCustomerPaymentJournalEntry: vi.fn().mockResolvedValue("entry") }));
vi.mock("@/lib/notifications-internal", () => ({ createInternalNotification: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/webhooks/business-events", async (original) => ({
  ...await original<typeof import("@/lib/webhooks/business-events")>(),
  emitPaymentOutcome: vi.fn().mockResolvedValue(undefined),
  emitInvoiceEvents: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/revalidate-analytics", () => ({ revalidateSocietyAnalytics: vi.fn() }));

import { getPayment } from "@/lib/gocardless-sepa";
import { computeTenantBalances } from "@/lib/tenant-balances";
import { POST as stripePOST } from "./stripe-connect/route";
import { POST as gocardlessPOST } from "./gocardless/route";
import { createInvoicePaymentLink } from "@/actions/tenant-payment";
import { emitPaymentOutcome } from "@/lib/webhooks/business-events";
import { createInternalNotification } from "@/lib/notifications-internal";

// ─── Base en mémoire ────────────────────────────────────────────────────────

type Row = Record<string, unknown>;
type Store = { invoice: Row; creditNotes: Row[]; payments: Row[]; adjustments: Row[]; notifications: Row[] };
let db: Store;
let seq = 0;

function snapshot() {
  return structuredClone({
    ...db.invoice,
    payments: db.payments.filter((p) => p.invoiceId === db.invoice.id),
    creditNotes: db.creditNotes,
    society: { stripeConnectId: "acct_bailleur" },
  });
}

function matches(row: Row, where: Row | undefined): boolean {
  if (!where) return true;
  return Object.entries(where).every(([key, cond]) => {
    if (key === "OR") return (cond as Row[]).some((c) => matches(row, c));
    if (key === "AND") return (cond as Row[]).every((c) => matches(row, c));
    if (cond && typeof cond === "object" && !(cond instanceof Date)) {
      const c = cond as Row;
      if ("in" in c) return (c.in as unknown[]).includes(row[key]);
      if ("contains" in c) return typeof row[key] === "string" && (row[key] as string).includes(c.contains as string);
      if ("not" in c) return row[key] !== c.not;
      return true;
    }
    return row[key] === cond;
  });
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function installFakePrisma() {
  // Verrou de ligne : une transaction à la fois (une seule facture en jeu).
  let lock: Promise<unknown> = Promise.resolve();
  prismaMock.$transaction.mockImplementation(((fn: (tx: typeof prismaMock) => Promise<unknown>) => {
    const run = lock.then(() => fn(prismaMock));
    lock = run.catch(() => undefined);
    return run;
  }) as never);
  prismaMock.$queryRaw.mockResolvedValue([] as never);
  prismaMock.invoice.findUnique.mockImplementation((async () => { await tick(); return snapshot(); }) as never);
  prismaMock.invoice.findFirst.mockImplementation((async () => { await tick(); return snapshot(); }) as never);
  prismaMock.invoice.findMany.mockImplementation((async () => [snapshot()]) as never);
  prismaMock.invoice.update.mockImplementation((async ({ data }: { data: Row }) => {
    Object.assign(db.invoice, data);
    return db.invoice;
  }) as never);
  prismaMock.payment.create.mockImplementation((async ({ data }: { data: Row }) => {
    const row = { id: `pay-${++seq}`, method: null, reference: null, notes: null, ...data };
    db.payments.push(row);
    return row;
  }) as never);
  prismaMock.tenantBalanceAdjustment.findFirst.mockImplementation((async ({ where }: { where?: Row }) =>
    db.adjustments.find((a) => matches(a, where)) ?? null) as never);
  prismaMock.tenantBalanceAdjustment.findMany.mockImplementation((async ({ where }: { where?: Row } = {}) =>
    db.adjustments.filter((a) => matches(a, where))) as never);
  prismaMock.tenantBalanceAdjustment.create.mockImplementation((async ({ data }: { data: Row }) => {
    const row = { id: `adj-${++seq}`, isReconciled: false, reconciledBankTransactionId: null, ...data };
    db.adjustments.push(row);
    return row;
  }) as never);
  prismaMock.sepaMandate.findFirst.mockResolvedValue({ id: "mandat" } as never);
  prismaMock.society.findUnique.mockResolvedValue({ stripeConnectId: "acct_bailleur", stripeConnectStatus: "active", name: "SCI", userSocieties: [] } as never);
  prismaMock.userSociety.findMany.mockResolvedValue([{ userId: "gestionnaire" }] as never);
  prismaMock.notification.create.mockImplementation((async ({ data }: { data: Row }) => {
    db.notifications.push(data);
    return data;
  }) as never);
  prismaMock.bankReconciliation.findMany.mockResolvedValue([] as never);
}

function seed(opts: { creditNotes?: Row[] } = {}) {
  seq = 0;
  db = {
    invoice: {
      id: "inv-1", societyId: "soc-1", tenantId: "ten-1", leaseId: "bail-1", invoiceNumber: "FAC-1",
      invoiceType: "APPEL_LOYER", totalTTC: 1000, isThirdPartyManaged: false, expectedNetAmount: null,
      status: "ENVOYEE", dueDate: new Date("2027-01-31"), sepaPaymentId: "PM1", sepaStatus: "SUBMITTED",
      stripeCheckoutSessionId: null, stripePaymentPaidAt: null, creditNoteFor: null,
    },
    creditNotes: opts.creditNotes ?? [],
    payments: [],
    adjustments: [],
    notifications: [],
  };
}

// ─── Livraisons ─────────────────────────────────────────────────────────────

const GC_SECRET = "gc_webhook_secret";

async function gocardless(action: "confirmed" | "failed", amountCents = 100000) {
  vi.mocked(getPayment).mockResolvedValue({
    id: "PM1", currency: "EUR", amount: amountCents, status: "confirmed",
    charge_date: "2026-12-10", links: { mandate: "MD1" },
  } as never);
  const rawBody = JSON.stringify({
    events: [{ id: `EV-${action}`, created_at: new Date().toISOString(), resource_type: "payments", action, links: { payment: "PM1" } }],
  });
  const signature = createHmac("sha256", GC_SECRET).update(Buffer.from(rawBody)).digest("hex");
  const res = await gocardlessPOST(new Request("http://localhost/api/webhooks/gocardless", {
    method: "POST", body: rawBody, headers: { "webhook-signature": signature },
  }) as never);
  expect(res.status).toBe(200);
}

async function stripe(session: { id: string; amountCents: number; paymentIntent?: string; eventId?: string }) {
  constructEvent.mockReturnValueOnce({
    id: session.eventId ?? `evt_${session.id}`,
    type: "checkout.session.completed",
    account: "acct_bailleur",
    data: {
      object: {
        id: session.id,
        payment_intent: session.paymentIntent ?? `pi_${session.id}`,
        metadata: { mygestia_invoice_id: "inv-1" },
        payment_status: "paid",
        currency: "eur",
        amount_total: session.amountCents,
      },
    },
  });
  const res = await stripePOST(new Request("http://localhost/api/webhooks/stripe-connect", {
    method: "POST", body: "{}", headers: { "stripe-signature": "sig_test" },
  }) as never);
  expect(res.status).toBe(200);
}

async function tenantBalance() {
  // `+ 0` : −0 (arrondi d'un solde nul) devient 0.
  return ((await computeTenantBalances("soc-1", ["ten-1"])).get("ten-1") ?? 0) + 0;
}

const sum = (rows: Row[]) => Math.round(rows.reduce((s, r) => s + (r.amount as number), 0) * 100) / 100;

describe("Encaissements mixtes SEPA + Stripe — A299", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.STRIPE_CONNECT_WEBHOOK_SECRET = "whsec_test";
    process.env.GOCARDLESS_PAYMENTS_WEBHOOK_SECRET = GC_SECRET;
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    seed();
    installFakePrisma();
    prismaMock.verificationToken.createMany.mockResolvedValue({ count: 1 });
  });

  it("rejeu d'une ancienne session Stripe après le rejet du SEPA : aucun crédit fictif (solde 0)", async () => {
    await gocardless("confirmed");                       // SEPA 1 000 € : facture soldée
    await stripe({ id: "cs_ancien", amountCents: 100000 }); // ancien lien payé : 1 000 € au crédit
    await stripe({ id: "cs_ancien", amountCents: 100000 }); // livraison répétée immédiate
    expect(await tenantBalance()).toBe(-1000);           // crédit réel : 2 000 € reçus pour 1 000 € dus
    await gocardless("failed");                          // rejet du SEPA
    expect(await tenantBalance()).toBe(0);
    await stripe({ id: "cs_ancien", amountCents: 100000 }); // nouvelle livraison de la même session

    expect(await tenantBalance()).toBe(0);
    expect(db.payments.filter((p) => p.method === "carte")).toHaveLength(0);
    expect(db.adjustments).toHaveLength(1);
    expect(db.adjustments[0]).toMatchObject({ amount: -1000, reference: "cs_ancien", source: "STRIPE_TROP_PERCU" });
    // Le rejet n'a contre-passé que le prélèvement.
    expect(db.payments.map((p) => [p.method, p.amount])).toEqual([["SEPA", 1000], ["SEPA", -1000]]);
  });

  it("rejet partiel : SEPA 400 €, carte 1 000 €, rejet, rejeu — solde 0 et un seul enregistrement de la session", async () => {
    await gocardless("confirmed", 40000);
    await stripe({ id: "cs_1", amountCents: 100000 });
    expect(sum(db.payments.filter((p) => p.method === "carte"))).toBe(600);
    expect(sum(db.adjustments)).toBe(-400);
    await gocardless("failed");
    await stripe({ id: "cs_1", amountCents: 100000 });

    expect(await tenantBalance()).toBe(0);
    expect(db.payments.filter((p) => p.method === "carte")).toHaveLength(1);
    expect(db.adjustments).toHaveLength(1);
  });

  it("ordre inversé : rejet du SEPA reçu avant le paiement Stripe, puis rejeu", async () => {
    await gocardless("confirmed");
    await gocardless("failed");
    await stripe({ id: "cs_1", amountCents: 100000 });
    await stripe({ id: "cs_1", amountCents: 100000 });

    expect(await tenantBalance()).toBe(0);
    expect(db.payments.filter((p) => p.method === "carte").map((p) => p.amount)).toEqual([1000]);
    expect(db.adjustments).toHaveLength(0);
    expect(db.invoice.status).toBe("PAYE");
  });

  it("paiement Stripe reçu avant la confirmation du SEPA, puis rejet du SEPA : solde 0", async () => {
    await stripe({ id: "cs_1", amountCents: 100000 });
    await gocardless("confirmed");
    expect(await tenantBalance()).toBe(-1000); // deux encaissements réels
    await gocardless("failed");
    await stripe({ id: "cs_1", amountCents: 100000 });
    expect(await tenantBalance()).toBe(0);
  });

  it("double rejeu simultané après le rejet du SEPA : aucun enregistrement supplémentaire", async () => {
    await gocardless("confirmed");
    await stripe({ id: "cs_ancien", amountCents: 100000 });
    await gocardless("failed");
    await Promise.all([
      stripe({ id: "cs_ancien", amountCents: 100000 }),
      stripe({ id: "cs_ancien", amountCents: 100000 }),
    ]);

    expect(await tenantBalance()).toBe(0);
    expect(db.payments.filter((p) => p.method === "carte")).toHaveLength(0);
    expect(db.adjustments).toHaveLength(1);
  });

  it("première livraison doublée simultanément : un seul paiement", async () => {
    await Promise.all([
      stripe({ id: "cs_1", amountCents: 100000 }),
      stripe({ id: "cs_1", amountCents: 100000 }),
    ]);
    expect(db.payments).toHaveLength(1);
    expect(db.adjustments).toHaveLength(0);
    expect(await tenantBalance()).toBe(0);
  });

  it("même paiement Stripe (payment_intent) livré sous une autre session : ignoré", async () => {
    await gocardless("confirmed");
    await stripe({ id: "cs_1", amountCents: 100000, paymentIntent: "pi_commun" });
    await gocardless("failed");
    await stripe({ id: "cs_2", amountCents: 100000, paymentIntent: "pi_commun" });

    expect(await tenantBalance()).toBe(0);
    expect(db.payments.filter((p) => p.method === "carte")).toHaveLength(0);
    expect(db.adjustments).toHaveLength(1);
  });
});

describe("Trop-perçu d'un centime — A301", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.STRIPE_CONNECT_WEBHOOK_SECRET = "whsec_test";
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  it("carte de 1 000 € après un avoir de 0,01 € : 999,99 € imputés et 0,01 € au crédit (solde −0,01 €)", async () => {
    seed({ creditNotes: [{ id: "av-1", tenantId: "ten-1", invoiceType: "AVOIR", status: "VALIDEE", totalTTC: -0.01 }] });
    installFakePrisma();
    // L'avoir figure aussi au compte du locataire.
    prismaMock.invoice.findMany.mockImplementation((async () => [
      snapshot(),
      { id: "av-1", tenantId: "ten-1", invoiceType: "AVOIR", totalTTC: -0.01, creditNoteFor: { status: "PAYE" }, payments: [] },
    ]) as never);

    await stripe({ id: "cs_1", amountCents: 100000 });

    expect(db.payments.map((p) => p.amount)).toEqual([999.99]);
    expect(db.adjustments.map((a) => a.amount)).toEqual([-0.01]);
    expect(db.invoice.status).toBe("PAYE");
    expect(await tenantBalance()).toBe(-0.01);
  });

  it("paiement d'un centime sur une facture soldée : porté au crédit", async () => {
    seed();
    installFakePrisma();
    db.payments.push({ id: "vir", invoiceId: "inv-1", amount: 1000, method: "virement", reference: "VIR-1" });
    db.invoice.status = "PAYE";
    await stripe({ id: "cs_1", amountCents: 1 });
    expect(db.adjustments.map((a) => a.amount)).toEqual([-0.01]);
    expect(await tenantBalance()).toBe(-0.01);
  });

  it("paiement d'un centime sur un reste dû d'un centime : imputé et facture soldée", async () => {
    seed();
    installFakePrisma();
    db.payments.push({ id: "vir", invoiceId: "inv-1", amount: 999.99, method: "virement", reference: "VIR-1" });
    db.invoice.status = "PARTIELLEMENT_PAYE";
    await stripe({ id: "cs_1", amountCents: 1 });
    expect(db.payments.filter((p) => p.method === "carte").map((p) => p.amount)).toEqual([0.01]);
    expect(db.invoice.status).toBe("PAYE");
    expect(await tenantBalance()).toBe(0);
  });
});

// ─── Revue adverse A299 (16/12/2026) ────────────────────────────────────────

describe("Revue A299 — crédit carte après rejet du SEPA", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.STRIPE_CONNECT_WEBHOOK_SECRET = "whsec_test";
    process.env.GOCARDLESS_PAYMENTS_WEBHOOK_SECRET = GC_SECRET;
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    seed();
    installFakePrisma();
    prismaMock.verificationToken.createMany.mockResolvedValue({ count: 1 });
  });

  const creditNotices = () => db.notifications.filter((n) => n.title === "Crédit carte à imputer");

  it("scénario complet : facture rouverte, crédit équivalent — avertissement unique, aucun lien de paiement", async () => {
    await gocardless("confirmed");
    await stripe({ id: "cs_ancien", amountCents: 100000 });
    expect(creditNotices()).toHaveLength(0);
    await gocardless("failed");
    await gocardless("failed"); // rejeu du rejet : pas de second avertissement

    expect(db.invoice.status).not.toBe("PAYE");
    expect(await tenantBalance()).toBe(0);
    expect(creditNotices()).toHaveLength(1);
    expect(creditNotices()[0].message).toContain("1000.00 €");
    const res = await createInvoicePaymentLink("soc-1", "inv-1");
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/Imputez ce crédit/);
    expect(sessions.create).not.toHaveBeenCalled();
  });

  it("cas partiel 400/1 000 : reste dû 400 € couvert par le crédit de 400 € — avertissement, aucun lien", async () => {
    await gocardless("confirmed", 40000);
    await stripe({ id: "cs_1", amountCents: 100000 });
    await gocardless("failed");

    expect(db.invoice.status).toBe("PARTIELLEMENT_PAYE");
    expect(await tenantBalance()).toBe(0);
    expect(creditNotices()).toHaveLength(1);
    expect(creditNotices()[0].message).toContain("400.00 €");
    const res = await createInvoicePaymentLink("soc-1", "inv-1");
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/Imputez ce crédit/);
  });

  it("rejet sans crédit carte : aucun avertissement, un lien reste possible", async () => {
    sessions.create.mockResolvedValue({ id: "cs_nouveau", url: "https://example.org/payer" });
    await gocardless("confirmed");
    await gocardless("failed");
    expect(creditNotices()).toHaveLength(0);
    prismaMock.$queryRaw.mockResolvedValueOnce([{id:"soc-1"}]);
    const res = await createInvoicePaymentLink("soc-1", "inv-1");
    expect(res.success).toBe(true);
    expect(sessions.create.mock.calls[0][0].line_items[0].price_data.unit_amount).toBe(100000);
  });
});

describe("Revue A299 — sondes adverses reprises", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.STRIPE_CONNECT_WEBHOOK_SECRET = "whsec_test";
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    seed();
    installFakePrisma();
    db.invoice.sepaPaymentId = null;
  });

  it.each(["ANNULEE", "BROUILLON", "IRRECOUVRABLE"])("facture %s payée par un ancien lien : statut inchangé, tout au crédit", async (status) => {
    db.invoice.status = status;
    await stripe({ id: "cs_x", amountCents: 100000 });
    expect(db.invoice.status).toBe(status);
    expect(db.payments).toHaveLength(0);
    expect(db.adjustments.map((a) => a.amount)).toEqual([-1000]);
    expect(vi.mocked(createInternalNotification)).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Trop-perçu sur un paiement en ligne", message: expect.stringContaining("la facture est inchangée") }),
    );
  });

  it("facture LITIGIEUX payée en partie : reste en litige", async () => {
    db.invoice.status = "LITIGIEUX";
    await stripe({ id: "cs_x", amountCents: 40000 });
    expect(db.invoice.status).toBe("LITIGIEUX");
  });

  it("note d'un paiement manuel citant la session : le paiement Stripe est enregistré", async () => {
    db.payments.push({ id: "man", invoiceId: "inv-1", amount: 10, method: "virement", reference: "VIR", notes: "relance envoyée, lien cs_live_abc ouvert" });
    await stripe({ id: "cs_live_abc", amountCents: 100000 });
    expect(db.payments.filter((p) => p.method === "carte").map((p) => p.amount)).toEqual([990]);
    expect(db.adjustments.map((a) => a.amount)).toEqual([-10]);
  });

  it("panne d'envoi des webhooks sortants : réponse 200, paiement enregistré une fois", async () => {
    vi.mocked(emitPaymentOutcome).mockRejectedValueOnce(new Error("panne"));
    await stripe({ id: "cs_e", amountCents: 100000 });
    await stripe({ id: "cs_e", amountCents: 100000 });
    expect(db.payments).toHaveLength(1);
    expect(vi.mocked(emitPaymentOutcome)).toHaveBeenCalledTimes(1);
  });

  it("excédent seul sur facture soldée : aucun événement de paiement sortant", async () => {
    db.invoice.status = "PAYE";
    db.payments.push({ id: "vir", invoiceId: "inv-1", amount: 1000, method: "virement", reference: "VIR-1" });
    await stripe({ id: "cs_s6", amountCents: 50000 });
    expect(vi.mocked(emitPaymentOutcome)).not.toHaveBeenCalled();
    expect(db.adjustments.map((a) => a.amount)).toEqual([-500]);
  });

  it("total à fraction de centime : tout le montant encaissé est représenté", async () => {
    db.invoice.totalTTC = 929.025;
    await stripe({ id: "cs_s7", amountCents: 92903 });
    expect(db.invoice.status).toBe("PAYE");
    const represented = sum(db.payments) - sum(db.adjustments);
    expect(Math.round(represented * 100)).toBe(92903);
  });
});
