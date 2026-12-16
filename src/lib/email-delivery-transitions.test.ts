import { describe, expect, it } from "vitest";
import {
  canTransitionDeliveryStatus,
  deliveryEventTransition,
  deliveryStatusPredecessors,
  resendEventDate,
  resendMessageId,
} from "./email-delivery-transitions";

describe("email-delivery-transitions", () => {
  it("ordonne envoyé < retardé < livré, échecs terminaux", () => {
    expect(canTransitionDeliveryStatus("SENT", "DELIVERY_DELAYED")).toBe(true);
    expect(canTransitionDeliveryStatus("DELIVERY_DELAYED", "DELIVERED")).toBe(true);
    expect(canTransitionDeliveryStatus("DELIVERED", "DELIVERY_DELAYED")).toBe(false);
    expect(canTransitionDeliveryStatus("DELIVERED", "BOUNCED")).toBe(true);
    expect(canTransitionDeliveryStatus("DELIVERED", "COMPLAINED")).toBe(true);
    expect(canTransitionDeliveryStatus("BOUNCED", "DELIVERED")).toBe(false);
    expect(canTransitionDeliveryStatus("FAILED", "COMPLAINED")).toBe(false);
    expect(deliveryStatusPredecessors("SENT")).toEqual(["SENDING"]);
    expect(canTransitionDeliveryStatus("SENDING", "DELIVERED")).toBe(true);
    expect(deliveryStatusPredecessors("SENDING")).toEqual([]);
  });

  it("traite email.failed et email.suppressed comme des échecs motivés", () => {
    expect(deliveryEventTransition("email.failed", { failed: { reason: "quota" } })).toMatchObject({
      next: "FAILED",
      errorMessage: expect.stringContaining("quota"),
    });
    expect(deliveryEventTransition("email.suppressed", { suppressed: { message: "liste", type: "x" } })).toMatchObject({
      next: "FAILED",
    });
    expect(deliveryEventTransition("email.opened")).toBeNull();
    expect(deliveryEventTransition("email.clicked")).toBeNull();
  });

  it("lit l'identifiant et la date de l'événement", () => {
    expect(resendMessageId({ data: { email_id: " e-1 " } })).toBe("e-1");
    expect(resendMessageId({ data: {} })).toBeNull();
    expect(resendEventDate({ created_at: "2026-12-16T08:15:00.000Z" })).toEqual(new Date("2026-12-16T08:15:00.000Z"));
  });
});
