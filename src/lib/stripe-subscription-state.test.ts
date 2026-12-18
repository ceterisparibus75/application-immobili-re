/**
 * Date de fin d'une résiliation programmée (décision « Autoriser dès résiliation » du
 * 17/12/2026) : `cancel_at`, sinon fin de période quand seule `cancel_at_period_end` est posée.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/stripe", () => ({ planIdFromPriceId: vi.fn(() => "STARTER") }));

import { stripeSubscriptionState } from "./stripe-subscription-state";

const base = { status: "active" as const, items: { data: [{ price: { id: "price_starter" }, current_period_end: 1_900_000_000 }] } };

describe("stripeSubscriptionState — résiliation programmée", () => {
  it("cancel_at fait foi", () => {
    expect(stripeSubscriptionState({ ...base, cancel_at: 1_850_000_000, cancel_at_period_end: true }, "STARTER").cancelAt).toEqual(new Date(1_850_000_000_000));
  });
  it("cancel_at_period_end seul : fin de la période en cours", () => {
    expect(stripeSubscriptionState({ ...base, cancel_at: null, cancel_at_period_end: true }, "STARTER").cancelAt).toEqual(new Date(1_900_000_000_000));
  });
  it("aucune résiliation programmée : null", () => {
    expect(stripeSubscriptionState({ ...base, cancel_at: null, cancel_at_period_end: false }, "STARTER").cancelAt).toBeNull();
  });
});
