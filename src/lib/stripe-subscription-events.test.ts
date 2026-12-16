import { describe, expect, it } from "vitest";
import {
  decideSubscriptionEvent,
  invoiceSubscriptionId,
  needsCurrentSubscriptionCheck,
} from "./stripe-subscription-events";

describe("invoiceSubscriptionId (A184)", () => {
  it("lit l'ancien format invoice.subscription (chaîne ou objet)", () => {
    expect(invoiceSubscriptionId({ subscription: "sub_1" })).toBe("sub_1");
    expect(invoiceSubscriptionId({ subscription: { id: "sub_2" } })).toBe("sub_2");
  });

  it("lit le nouveau format invoice.parent.subscription_details.subscription", () => {
    expect(
      invoiceSubscriptionId({ parent: { type: "subscription_details", subscription_details: { subscription: "sub_3" } } })
    ).toBe("sub_3");
    expect(invoiceSubscriptionId({ parent: { subscription_details: { subscription: { id: "sub_4" } } } })).toBe("sub_4");
  });

  it("rend null pour une facture sans abonnement", () => {
    expect(invoiceSubscriptionId({ parent: null, subscription: null })).toBeNull();
    expect(invoiceSubscriptionId({ parent: { type: "quote_details", subscription_details: null } })).toBeNull();
    expect(invoiceSubscriptionId(null)).toBeNull();
  });
});

describe("decideSubscriptionEvent (A183)", () => {
  const local = { stripeSubscriptionId: "sub_new", status: "ACTIVE" };

  it("applique l'abonnement courant et le premier abonnement d'une société", () => {
    expect(decideSubscriptionEvent({ local, incoming: { id: "sub_new", status: "canceled", created: 1 } }).apply).toBe(true);
    expect(decideSubscriptionEvent({ local: null, incoming: { id: "sub_x", status: "active", created: 1 } }).apply).toBe(true);
    expect(
      decideSubscriptionEvent({ local: { stripeSubscriptionId: null, status: "TRIALING" }, incoming: { id: "sub_x", status: "active", created: 1 } }).apply
    ).toBe(true);
  });

  it("ignore un ancien abonnement résilié", () => {
    const decision = decideSubscriptionEvent({ local, incoming: { id: "sub_old", status: "canceled", created: 1 } });
    expect(decision.apply).toBe(false);
  });

  it("ignore un autre abonnement vivant mais antérieur à l'abonnement courant actif", () => {
    const decision = decideSubscriptionEvent({
      local,
      incoming: { id: "sub_old", status: "active", created: 100 },
      current: { status: "active", created: 200 },
    });
    expect(decision.apply).toBe(false);
  });

  it("applique un abonnement plus récent, ou celui qui succède à un abonnement terminé", () => {
    expect(
      decideSubscriptionEvent({ local, incoming: { id: "sub_newer", status: "active", created: 300 }, current: { status: "active", created: 200 } }).apply
    ).toBe(true);
    expect(
      decideSubscriptionEvent({ local, incoming: { id: "sub_newer", status: "active", created: 100 }, current: { status: "canceled", created: 200 } }).apply
    ).toBe(true);
    expect(decideSubscriptionEvent({ local, incoming: { id: "sub_newer", status: "trialing", created: 100 }, current: null }).apply).toBe(true);
    expect(
      decideSubscriptionEvent({ local: { stripeSubscriptionId: "sub_new", status: "CANCELED" }, incoming: { id: "sub_newer", status: "active", created: 1 } }).apply
    ).toBe(true);
  });

  it("ne tranche jamais sans avoir lu l'abonnement courant", () => {
    expect(decideSubscriptionEvent({ local, incoming: { id: "sub_newer", status: "active", created: 300 } }).apply).toBe(false);
    expect(needsCurrentSubscriptionCheck(local, { id: "sub_newer", status: "active" })).toBe(true);
    expect(needsCurrentSubscriptionCheck(local, { id: "sub_old", status: "canceled" })).toBe(false);
    expect(needsCurrentSubscriptionCheck(local, { id: "sub_new", status: "active" })).toBe(false);
  });
});
