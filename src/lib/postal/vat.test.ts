import { afterEach, beforeEach, it, expect, vi } from "vitest";
import type Stripe from "stripe";
import { validPostalCheckout, postalVat, verifyPostalVat } from "./vat";
beforeEach(() => {
  vi.stubEnv("VERCEL_ENV", "preview");
  vi.stubEnv("VERCEL_GIT_COMMIT_REF", "codex/recette-postale");
  vi.stubEnv("POSTAL_TEST_VAT_FR", "txr_FR");
  vi.stubEnv("POSTAL_TEST_VAT_RE", "txr_RE");
});
afterEach(() => vi.unstubAllEnvs());
for (const profile of ["PRO_FR", "PRO_RE", "PART_FR", "PART_RE"] as const) {
  for (const cents of [166, 977]) {
    it(profile + " à " + cents + " centimes, contrôles du webhook", () => {
      const vat = postalVat(profile, cents);
      const tax =
        profile === "PRO_FR"
          ? cents === 166
            ? 33
            : 195
          : cents === 166
            ? 14
            : 83;
      const reunion = profile.endsWith("_RE");
      const address = reunion
        ? { country: "RE", postal_code: "97400" }
        : { country: "FR", postal_code: "75001" };
      const session = {
        livemode: false,
        customer_details: { address },
        automatic_tax: { enabled: false },
        metadata: { postalPayer: profile, postalRate: vat.rate },
        total_details: { amount_tax: tax },
        amount_total: cents + tax,
      } as unknown as Stripe.Checkout.Session;
      expect(verifyPostalVat(session, vat, cents)).toBe(true);
      for (const changed of [
        { livemode: true },
        { amount_total: cents },
        { total_details: { amount_tax: 0 } },
        { metadata: {} },
        {
          customer_details: {
            address: {
              country: "FR",
              postal_code: reunion ? "75001" : "97400",
            },
          },
        },
        { customer_details: null },
      ]) {
        expect(
          verifyPostalVat(
            { ...session, ...changed } as Stripe.Checkout.Session,
            vat,
            cents,
          ),
        ).toBe(false);
      }
    });
  }
}

it.each(["PRO_FR", "PRO_RE", "PART_FR", "PART_RE"] as const)(
  "TVA réelle, %s",
  (payer) => {
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("POSTAL_VAT_FR", "txr_liveFR");
    vi.stubEnv("POSTAL_VAT_RE", "txr_liveRE");
    const expectedRate = payer === "PRO_FR" ? "txr_liveFR" : "txr_liveRE";
    const vat = postalVat(payer, 947);
    expect(vat.rate).toBe(expectedRate);
    expect(vat.tax).toBe(payer === "PRO_FR" ? 189 : 80);
    const address = payer.endsWith("_RE")
      ? { country: "RE", postal_code: "97400" }
      : { country: "FR", postal_code: "75001" };
    const session = {
      livemode: true,
      customer_details: { address },
      automatic_tax: { enabled: false },
      metadata: { postalPayer: payer, postalRate: expectedRate },
      total_details: { amount_tax: vat.tax },
      amount_total: vat.gross,
    } as unknown as Stripe.Checkout.Session;
    const open = {
      ...session, currency: "eur", mode: "payment" as const, amount_subtotal: 947,
      metadata: { ...session.metadata, postalId: "id" },
    };
    expect(validPostalCheckout(open, "id", 947, vat)).toBe(true);
    expect(validPostalCheckout(open, "id", 947, undefined)).toBe(false);
    expect(validPostalCheckout({ ...open, amount_total: 947 }, "id", 947, vat)).toBe(false);
    expect(verifyPostalVat(session, vat, 947)).toBe(true);
    expect(verifyPostalVat({ ...session, livemode: false }, vat, 947)).toBe(
      false,
    );
    expect(
      verifyPostalVat({ ...session, amount_total: vat.gross + 1 }, vat, 947),
    ).toBe(false);
    vi.stubEnv("POSTAL_VAT_RE", undefined);
    expect(() => postalVat("PART_RE", 947)).toThrow();
  },
);
