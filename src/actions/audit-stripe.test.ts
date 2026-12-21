vi.mock("@/lib/stripe-delay", () => ({ planStripe: vi.fn().mockResolvedValue(null), clearStripe: {} }));
import { planStripe } from "@/lib/stripe-delay";
import { beforeEach, it, expect, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import { attestRequester } from "./rgpd-identity";
import { cancelStripeRequest, createInvoicePaymentLink, disconnectStripeConnect, startStripeConnectOAuth } from "./tenant-payment";
import { invoiceRemainingDue } from "@/lib/invoice-unpaid";

const sessions = vi.hoisted(() => ({ create: vi.fn(), retrieve: vi.fn(), expire: vi.fn() }));
vi.mock("@/lib/stripe", () => ({ getStripe: () => ({ checkout: { sessions } }) }));
vi.mock("@/lib/action-society", () => ({
  requireSocietyActionContext: async () => ({ userId: "test" }), UnauthenticatedActionError: Error,
}));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn() }));
const security = vi.hoisted(() => ({ verifyUserPassword: vi.fn(), recentAdminRefusal: vi.fn(), alertStripeConnectChange: vi.fn() }));
vi.mock("@/lib/bank-change", () => ({ verifyUserPassword: security.verifyUserPassword }));
vi.mock("@/lib/security-alerts", () => ({
  recentAdminRefusal: security.recentAdminRefusal,
  alertStripeConnectChange: security.alertStripeConnectChange,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const balances = vi.hoisted(() => ({ value: 1000 }));
vi.mock("@/lib/tenant-balances", () => ({
  computeTenantBalances: vi.fn(async (_s: string, ids: string[]) => new Map(ids.map((id) => [id, balances.value]))),
}));

const invoice = {
  id: "i", invoiceType: "APPEL_LOYER", status: "PARTIELLEMENT_PAYE", totalTTC: 1000,
  payments: [{ amount: 300 }], creditNotes: [{ status: "PAYE", invoiceType: "AVOIR", totalTTC: -200 }],
};
const openSession = {
  metadata: { mygestia_invoice_id: "i" }, currency: "eur", status: "open",
  url: "https://example.org/ancien", amount_total: 50000,
};

beforeEach(() => {
  vi.clearAllMocks();
  security.verifyUserPassword.mockResolvedValue(null);
  security.recentAdminRefusal.mockResolvedValue(null);
  security.alertStripeConnectChange.mockResolvedValue(1);
  balances.value = 1000;
  sessions.create.mockResolvedValue({ id: "test", url: "https://example.org/nouveau" });
  prismaMock.society.findUnique.mockResolvedValue({ stripeConnectId: "acct", stripeConnectStatus: "active" } as never);
  prismaMock.invoice.findFirst.mockResolvedValue({ ...invoice, stripeCheckoutSessionId: "cs" } as never);
  prismaMock.$queryRaw.mockResolvedValue([{id:"s"}]);
  prismaMock.invoice.update.mockResolvedValue({} as never);
});

it("demande le montant de la relance après avoir", async () => {
  prismaMock.invoice.findFirst.mockResolvedValue(invoice as never);
  expect((await createInvoicePaymentLink("s", "i")).success).toBe(true);
  expect(sessions.create.mock.calls[0][0].line_items[0].price_data.unit_amount)
    .toBe(invoiceRemainingDue(invoice, { basis: "locataire" }) * 100);
});

it("expire le lien obsolète avant de créer le lien à 500 euros", async () => {
  sessions.retrieve.mockResolvedValue({ ...openSession, amount_total: 70000 });
  expect((await createInvoicePaymentLink("s", "i")).success).toBe(true);
  expect(sessions.expire).toHaveBeenCalledWith("cs", {}, { stripeAccount: "acct" });
  expect(sessions.expire.mock.invocationCallOrder[0]).toBeLessThan(sessions.create.mock.invocationCallOrder[0]);
  expect(sessions.create.mock.calls[0][0].line_items[0].price_data.unit_amount).toBe(50000);
});

it("réutilise une session ouverte au bon montant", async () => {
  sessions.retrieve.mockResolvedValue(openSession);
  expect((await createInvoicePaymentLink("s", "i")).data?.url).toBe(openSession.url);
  expect(sessions.create).not.toHaveBeenCalled();
  expect(sessions.expire).not.toHaveBeenCalled();
});

// ─── A300 (16/12/2026) : lien bloqué après rejet partiel ────────────────────
// Facture de 1 000 € : SEPA 400 € confirmé, carte 600 € (session cs_600), puis
// rejet du SEPA. Reste dû 400 €, statut PARTIELLEMENT_PAYE.
const apresRejetPartiel = {
  id: "i", societyId: "s", tenantId: "t", invoiceType: "APPEL_LOYER", status: "PARTIELLEMENT_PAYE", totalTTC: 1000,
  payments: [
    { amount: 400, reference: "GC:PM1" },
    { amount: 600, reference: "cs_600" },
    { amount: -400, reference: "GC-REV:PM1" },
  ],
  creditNotes: [],
  stripePaymentPaidAt: new Date("2026-12-10"),
  stripeCheckoutSessionId: "cs_600",
};
const sessionPayee = {
  metadata: { mygestia_invoice_id: "i" }, currency: "eur", status: "complete", amount_total: 60000, url: null,
};

it("A300 — après un rejet partiel, crée un nouveau lien pour le reste dû réel (400 €)", async () => {
  prismaMock.invoice.findFirst.mockResolvedValue(apresRejetPartiel as never);
  prismaMock.tenantBalanceAdjustment.findFirst.mockResolvedValue(null);
  sessions.retrieve.mockResolvedValue(sessionPayee);
  const res = await createInvoicePaymentLink("s", "i");
  expect(res.success).toBe(true);
  expect(sessions.expire).not.toHaveBeenCalled();
  expect(sessions.create.mock.calls[0][0].line_items[0].price_data.unit_amount).toBe(40000);
});

it("A300 — session payée dont le trop-perçu seul a été enregistré : nouveau lien possible", async () => {
  prismaMock.invoice.findFirst.mockResolvedValue({
    ...apresRejetPartiel, payments: [{ amount: 400, reference: "GC:PM1" }, { amount: -400, reference: "GC-REV:PM1" }],
  } as never);
  prismaMock.tenantBalanceAdjustment.findFirst.mockResolvedValue({ id: "adj" } as never);
  sessions.retrieve.mockResolvedValue(sessionPayee);
  const res = await createInvoicePaymentLink("s", "i");
  expect(res.success).toBe(true);
  expect(sessions.create.mock.calls[0][0].line_items[0].price_data.unit_amount).toBe(100000);
});

it("A300 — session payée mais pas encore enregistrée (webhook en attente) : refus explicite, aucun lien", async () => {
  prismaMock.invoice.findFirst.mockResolvedValue({ ...apresRejetPartiel, payments: [{ amount: 400, reference: "GC:PM1" }] } as never);
  prismaMock.tenantBalanceAdjustment.findFirst.mockResolvedValue(null);
  sessions.retrieve.mockResolvedValue(sessionPayee);
  const res = await createInvoicePaymentLink("s", "i");
  expect(res.success).toBe(false);
  expect(res.error).toMatch(/en cours d'enregistrement/);
  expect(sessions.create).not.toHaveBeenCalled();
});

it("refuse un lien pour une facture soldée, quel que soit son statut", async () => {
  prismaMock.invoice.findFirst.mockResolvedValue({
    ...invoice, status: "PARTIELLEMENT_PAYE", payments: [{ amount: 800 }], stripeCheckoutSessionId: null,
  } as never);
  const res = await createInvoicePaymentLink("s", "i");
  expect(res.success).toBe(false);
  expect(res.error).toMatch(/soldée/);
  expect(sessions.create).not.toHaveBeenCalled();
});

// ─── Revue A299 ─────────────────────────────────────────────────────────────

it("revue A299 — refuse le lien quand le crédit du locataire couvre le reste dû", async () => {
  prismaMock.invoice.findFirst.mockResolvedValue(apresRejetPartiel as never);
  balances.value = 0;
  const res = await createInvoicePaymentLink("s", "i");
  expect(res.success).toBe(false);
  expect(res.error).toMatch(/Imputez ce crédit/);
  expect(sessions.create).not.toHaveBeenCalled();
  expect(sessions.retrieve).not.toHaveBeenCalled();
});

it("revue A299 — reste dû inférieur à 0,50 € : refus en français, aucun appel Stripe", async () => {
  prismaMock.invoice.findFirst.mockResolvedValue({
    ...invoice, payments: [{ amount: 799.7 }], stripeCheckoutSessionId: null,
  } as never);
  const res = await createInvoicePaymentLink("s", "i");
  expect(res.success).toBe(false);
  expect(res.error).toBe("Le reste dû (0,30 €) est inférieur au minimum de 0,50 € accepté pour un paiement par carte.");
  expect(sessions.create).not.toHaveBeenCalled();
});

it("revue A299 — traduit une erreur Stripe au lieu de l'afficher brute", async () => {
  prismaMock.invoice.findFirst.mockResolvedValue(invoice as never);
  // Objet simple : le module d'actions simulé assimile ici toute Error à une erreur d'authentification.
  sessions.create.mockRejectedValue({ type: "StripePermissionError", message: "No such account: 'acct'" });
  const res = await createInvoicePaymentLink("s", "i");
  expect(res.success).toBe(false);
  expect(res.error).toMatch(/reconnectez-le/);
  expect(res.error).not.toMatch(/No such account/);
});

it("revue A299 — la déconnexion ne supprime les liens qu’à échéance", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  prismaMock.society.findUnique.mockResolvedValue({ stripeConnectId: "acct" } as never);
  prismaMock.invoice.updateMany.mockResolvedValue({ count: 3 } as never);
  const res = await disconnectStripeConnect("s", "pw");
  expect(res.success).toBe(true);
  expect(planStripe).toHaveBeenCalledWith("s","test",null);
  expect(prismaMock.invoice.updateMany).not.toHaveBeenCalled();
});

it("sécurité du 20/12/2026 — déconnexion sans bon mot de passe : refus, compte Stripe conservé", async () => {
  security.verifyUserPassword.mockResolvedValue("Mot de passe incorrect : rien n'a été modifié.");
  const res = await disconnectStripeConnect("s", "faux");
  expect(res).toEqual({ success: false, error: "Mot de passe incorrect : rien n'a été modifié." });
  expect(prismaMock.society.update).not.toHaveBeenCalled();
  expect(security.alertStripeConnectChange).not.toHaveBeenCalled();
});

it("sécurité du 20/12/2026 — connexion d'un compte : mot de passe exigé et administrateur récent refusé", async () => {
  security.verifyUserPassword.mockResolvedValueOnce("Saisissez votre mot de passe");
  expect(await startStripeConnectOAuth("s")).toEqual({ success: false, error: "Saisissez votre mot de passe" });
  security.recentAdminRefusal.mockResolvedValueOnce("depuis moins de 48 heures");
  expect(await startStripeConnectOAuth("s", "pw")).toEqual({ success: false, error: "depuis moins de 48 heures" });
});

it("T10 — applique aussi la tolérance de relance au lien de paiement", async () => {
  prismaMock.invoice.findFirst.mockResolvedValue({ ...invoice, creditNotes: [], payments: [{ amount: 999.99 }] } as never);
  const result = await createInvoicePaymentLink("s", "i");
  expect(result.error).toMatch(/soldée/);
  expect(sessions.create).not.toHaveBeenCalled();
});
it("un changement de compte pendant la création empêche la publication du lien", async () => {
  prismaMock.invoice.findFirst.mockResolvedValue(invoice as never);
  prismaMock.$queryRaw.mockResolvedValueOnce([]);
  expect((await createInvoicePaymentLink("s","i")).success).toBe(false);
  expect(prismaMock.invoice.update).not.toHaveBeenCalled();
});

it("refuse l’annulation Stripe et l’attestation RGPD sans réauthentification réussie", async () => {
  security.verifyUserPassword.mockResolvedValue("Refus");
  expect(await cancelStripeRequest("s", "r", "incorrect")).toBe(false);
  expect(prismaMock.society.updateMany).not.toHaveBeenCalled();
  const form = new FormData();
  form.set("verified", "on");
  form.set("currentPassword", "incorrect");
  await expect(attestRequester("s", "request", form)).rejects.toThrow("NEXT_REDIRECT");
  expect(security.verifyUserPassword).toHaveBeenCalledTimes(2);
  expect(prismaMock.gdprRequest.updateMany).not.toHaveBeenCalled();
});
