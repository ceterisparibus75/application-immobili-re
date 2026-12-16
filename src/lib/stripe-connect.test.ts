// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const sessions = vi.hoisted(() => ({ retrieve: vi.fn(), expire: vi.fn() }));
vi.mock("@/lib/stripe", () => ({ getStripe: () => ({ checkout: { sessions } }) }));
vi.mock("@/lib/env", () => ({ env: process.env }));

import { expireInvoiceCheckout, stripeErrorMessage } from "./stripe-connect";

class FakeStripeError extends Error {
  constructor(public type: string, message: string, public code?: string) { super(message); }
}

describe("stripeErrorMessage (revue A299)", () => {
  it.each([
    ["StripeConnectionError", undefined, /momentanément indisponible/],
    ["StripeAPIError", undefined, /momentanément indisponible/],
    ["StripeRateLimitError", undefined, /Trop de demandes/],
    ["StripeAuthenticationError", undefined, /reconnectez-le/],
    ["StripePermissionError", undefined, /reconnectez-le/],
    ["StripeInvalidRequestError", "resource_missing", /n'existe plus/],
    ["StripeInvalidRequestError", "parameter_invalid_integer", /a refusé/],
    ["StripeCardError", undefined, /^Erreur par défaut$/],
  ])("%s (%s) → message français", (type, code, expected) => {
    const message = stripeErrorMessage(new FakeStripeError(type, "raw english", code), "Erreur par défaut");
    expect(message).toMatch(expected);
    expect(message).not.toContain("raw english");
  });

  it("garde le message d'une erreur de l'application", () => {
    expect(stripeErrorMessage(new Error("Cette facture est déjà soldée."), "x")).toBe("Cette facture est déjà soldée.");
    expect(stripeErrorMessage("inconnu", "Erreur par défaut")).toBe("Erreur par défaut");
  });
});

describe("expireInvoiceCheckout (revue A299)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("expire une session ouverte sur le compte connecté", async () => {
    sessions.retrieve.mockResolvedValue({ status: "open" });
    await expireInvoiceCheckout("acct", "cs_1");
    expect(sessions.expire).toHaveBeenCalledWith("cs_1", {}, { stripeAccount: "acct" });
  });

  it.each(["complete", "expired"])("laisse une session %s telle quelle", async (status) => {
    sessions.retrieve.mockResolvedValue({ status });
    await expireInvoiceCheckout("acct", "cs_1");
    expect(sessions.expire).not.toHaveBeenCalled();
  });
});
