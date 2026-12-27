/**
 * Relecture adverse du 16/12/2026 (abonnements) : sessions Checkout ouvertes dans deux
 * onglets, jours d'essai conservés, portail client sans changement de formule.
 * Client Stripe simulé : aucun appel réseau.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const stripeApi = vi.hoisted(() => ({
  customersUpdate: vi.fn(),
  sessionsList: vi.fn(),
  sessionsExpire: vi.fn(),
  sessionsCreate: vi.fn(),
  portalCreate: vi.fn(),
}));
const envMock = vi.hoisted(() => ({
  STRIPE_SECRET_KEY: "sk_test_fake",
  STRIPE_PORTAL_CONFIGURATION_ID: undefined as string | undefined,
}));

vi.mock("stripe", () => ({
  default: class {
    taxRates = { retrieve: async () => ({ active: true, inclusive: false, percentage: 20, country: "FR" }) };
    customers = { update: stripeApi.customersUpdate, retrieve: async () => ({ tax_exempt: "none", metadata: {} }) };
    checkout = { sessions: { list: stripeApi.sessionsList, expire: stripeApi.sessionsExpire, create: stripeApi.sessionsCreate } };
    billingPortal = { sessions: { create: stripeApi.portalCreate } };
  },
}));
vi.mock("@/lib/env", () => ({ env: envMock }));

import { createCheckoutSession, createCustomerPortalSession, expireOpenCheckoutSessions } from "./stripe";

const params = {
  societyId: "society-1",
  userId: "user-1",
  priceId: "price_pro_m",
  planId: "PRO",
  successUrl: "https://app/compte/abonnement?success=true&session_id={CHECKOUT_SESSION_ID}",
  cancelUrl: "https://app/compte/abonnement?canceled=true",
  stripeCustomerId: "cus_1",
  address: { country: "FR", postal_code:"75001", city:"Paris", line1:"1 rue de Test" },
  fiscal: { payer: "PRO_FR" as const, rate: "txr_FR", siret: "12345678901234", zip: "75001", percent: 20 },
};

beforeEach(() => {
  vi.clearAllMocks();
  envMock.STRIPE_PORTAL_CONFIGURATION_ID = undefined;
  stripeApi.sessionsList.mockResolvedValue({ data: [] });
  stripeApi.sessionsCreate.mockResolvedValue({ url: "https://checkout.stripe.com/s" });
  stripeApi.portalCreate.mockResolvedValue({ url: "https://billing.stripe.com/p" });
});

describe("deux onglets : une seule session Checkout ouverte par société", () => {
  it("expire les sessions encore ouvertes de la société, pas celles des autres", async () => {
    stripeApi.sessionsList.mockResolvedValue({
      data: [
        { id: "cs_1", metadata: { societyId: "society-1" } },
        { id: "cs_2", metadata: { societyId: "society-autre" } },
      ],
    });
    const expired = await expireOpenCheckoutSessions("society-1", "cus_1");
    expect(expired).toBe(1);
    expect(stripeApi.sessionsExpire).toHaveBeenCalledWith("cs_1");
    expect(stripeApi.sessionsExpire).not.toHaveBeenCalledWith("cs_2");
    expect(stripeApi.sessionsList).toHaveBeenCalledWith(expect.objectContaining({ status: "open", customer: "cus_1", limit: 100 }));
  });

  it("createCheckoutSession expire l'ancienne session avant d'en créer une nouvelle", async () => {
    stripeApi.sessionsList.mockResolvedValue({ data: [{ id: "cs_ancienne", metadata: { societyId: "society-1" } }] });
    await createCheckoutSession(params);
    expect(stripeApi.sessionsExpire).toHaveBeenCalledWith("cs_ancienne");
    expect(stripeApi.sessionsExpire.mock.invocationCallOrder[0]).toBeLessThan(stripeApi.sessionsCreate.mock.invocationCallOrder[0]);
  });

  it("seconde relecture : le Checkout porte toujours le client de la société", async () => {
    await createCheckoutSession(params);
    expect(stripeApi.sessionsCreate.mock.calls[0][0]).toEqual(expect.objectContaining({ customer: "cus_1" }));
  });

  it("seconde relecture : lecture paginée, limitée au client", async () => {
    stripeApi.sessionsList
      .mockResolvedValueOnce({ data: [{ id: "cs_a", metadata: { societyId: "society-1" } }], has_more: true })
      .mockResolvedValueOnce({ data: [{ id: "cs_b", metadata: {} }], has_more: false });
    const expired = await expireOpenCheckoutSessions("society-1", "cus_1");
    expect(expired).toBe(2);
    expect(stripeApi.sessionsList).toHaveBeenCalledTimes(2);
    expect(stripeApi.sessionsList.mock.calls[1][0]).toEqual(expect.objectContaining({ customer: "cus_1", starting_after: "cs_a" }));
  });
});

describe("jours d'essai conservés", () => {
  it("trialEnd devient subscription_data.trial_end (prioritaire sur trialDays)", async () => {
    const trialEnd = new Date("2027-01-10T00:00:00.000Z");
    await createCheckoutSession({ ...params, trialDays: 14, trialEnd });
    const arg = stripeApi.sessionsCreate.mock.calls[0][0];
    expect(arg.subscription_data.trial_end).toBe(Math.floor(trialEnd.getTime() / 1000));
    expect(arg.subscription_data).not.toHaveProperty("trial_period_days");
  });
});

describe("portail client", () => {
  it("utilise la configuration sans changement de formule si elle est renseignée", async () => {
    envMock.STRIPE_PORTAL_CONFIGURATION_ID = "bpc_sans_changement";
    await createCustomerPortalSession({ customerId: "cus_1", returnUrl: "https://app/compte/abonnement" });
    expect(stripeApi.portalCreate).toHaveBeenCalledWith(expect.objectContaining({ configuration: "bpc_sans_changement" }));
  });

  it("sans variable : configuration par défaut du compte Stripe", async () => {
    await createCustomerPortalSession({ customerId: "cus_1", returnUrl: "https://app/compte/abonnement" });
    expect(stripeApi.portalCreate.mock.calls[0][0]).not.toHaveProperty("configuration");
  });
});

it("reconduit le taux exclusif sur le contrat sans doubler la taxe", async () => {
  await createCheckoutSession(params);
  expect(stripeApi.customersUpdate).toHaveBeenCalledWith("cus_1", {address: params.address});
  expect(stripeApi.sessionsCreate.mock.calls[0][0]).toMatchObject({
    automatic_tax: { enabled: false },
    customer_update: { address: "never" },
    subscription_data: { default_tax_rates: ["txr_FR"], metadata: { fiscalPayer: "PRO_FR", fiscalSiret: params.fiscal.siret } },
  });
});
it("refuse un taux inversé avant Checkout", async () => {
  await expect(createCheckoutSession({...params, fiscal: {...params.fiscal, percent: 8.5}})).rejects.toThrow();
  expect(stripeApi.sessionsCreate).not.toHaveBeenCalled();
});
