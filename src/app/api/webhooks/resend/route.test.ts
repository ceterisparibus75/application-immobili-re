import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prismaMock } from "@/test/mocks/prisma";

const { verify, enforceWebhookRateLimit, applyResendDeliveryEvent } = vi.hoisted(() => ({
  verify: vi.fn(),
  enforceWebhookRateLimit: vi.fn().mockResolvedValue(null),
  applyResendDeliveryEvent: vi.fn().mockResolvedValue({ matched: 1 }),
}));

vi.mock("@/lib/env", () => ({ env: process.env }));
vi.mock("@/lib/webhook-rate-limit", () => ({ enforceWebhookRateLimit }));
vi.mock("@/lib/email-delivery-proof", () => ({ applyResendDeliveryEvent }));
vi.mock("svix", () => ({
  Webhook: vi.fn().mockImplementation(function Webhook() {
    return { verify };
  }),
}));

import { POST } from "./route";

function request(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/webhooks/resend", {
    method: "POST",
    body: JSON.stringify(body),
    headers: {
      "svix-id": "evt_123",
      "svix-timestamp": String(Math.floor(Date.now() / 1000)),
      "svix-signature": "v1,signature",
    },
  });
}

describe("POST /api/webhooks/resend", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.RESEND_WEBHOOK_SECRET = "whsec_test";
    prismaMock.chargeStatementDelivery.findMany.mockResolvedValue([
      { id: "delivery-1" },
    ] as never);
    prismaMock.chargeStatementDelivery.updateMany.mockResolvedValue({ count: 1 } as never);
    prismaMock.chargeStatementDeliveryEvent.findMany.mockResolvedValue([] as never);
  });

  it("marque une preuve de décompte comme livrée et historise l'événement", async () => {
    verify.mockReturnValue({
      type: "email.delivered",
      created_at: "2026-05-03T10:00:00.000Z",
      data: { email_id: "email-123", to: ["tenant@example.test"] },
    });

    const response = await POST(request({}));

    expect(response.status).toBe(200);
    expect(applyResendDeliveryEvent).toHaveBeenCalledWith({
      providerEventId: "evt_123",
      event: {
        type: "email.delivered",
        created_at: "2026-05-03T10:00:00.000Z",
        data: { email_id: "email-123", to: ["tenant@example.test"] },
      },
    });
    expect(prismaMock.chargeStatementDelivery.findMany).toHaveBeenCalledWith({
      where: { provider: "resend", OR: [{ providerMessageId: "email-123" }] },
      select: { id: true },
    });
    expect(prismaMock.chargeStatementDelivery.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: { in: ["delivery-1"] }, status: { in: ["SENDING", "SENT", "DELIVERY_DELAYED"] } }),
      data: expect.objectContaining({
        status: "DELIVERED",
        deliveredAt: new Date("2026-05-03T10:00:00.000Z"),
        lastEventAt: new Date("2026-05-03T10:00:00.000Z"),
        lastEventType: "email.delivered",
      }),
    });
    expect(prismaMock.chargeStatementDeliveryEvent.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          deliveryId: "delivery-1",
          provider: "resend",
          providerEventId: "evt_123",
          eventType: "email.delivered",
          occurredAt: new Date("2026-05-03T10:00:00.000Z"),
        }),
      ],
      skipDuplicates: true,
    });
  });

  it("rejette une signature invalide", async () => {
    verify.mockImplementation(() => {
      throw new Error("bad signature");
    });

    const response = await POST(request({}));

    expect(response.status).toBe(401);
  });
});

describe("POST /api/webhooks/resend — décomptes de charges (A228, A229)", () => {
  type Row = Record<string, unknown> & { id: string; status: string };
  let rows: Row[];

  beforeEach(async () => {
    vi.clearAllMocks();
    process.env.RESEND_WEBHOOK_SECRET = "whsec_test";
    const { fakeUpdateMany } = await import("@/test/fake-rows");
    rows = [
      {
        id: "delivery-1",
        status: "DELIVERED",
        deliveredAt: new Date("2026-12-16T08:20:00.000Z"),
        lastEventAt: new Date("2026-12-16T08:20:00.000Z"),
        lastEventType: "email.delivered",
        errorMessage: null,
      },
    ];
    prismaMock.chargeStatementDelivery.findMany.mockResolvedValue([{ id: "delivery-1" }] as never);
    prismaMock.chargeStatementDelivery.updateMany.mockImplementation(fakeUpdateMany(rows) as never);
    prismaMock.chargeStatementDeliveryEvent.findMany.mockResolvedValue([] as never);
  });

  it("A228 — un retard de 08 h 15 rejoué après la livraison de 08 h 20 laisse le décompte « Livré »", async () => {
    verify.mockReturnValue({
      type: "email.delivery_delayed",
      created_at: "2026-12-16T08:15:00.000Z",
      data: { email_id: "email-123" },
    });

    const response = await POST(request({}));

    expect(response.status).toBe(200);
    expect(rows[0].status).toBe("DELIVERED");
    expect(rows[0].lastEventAt).toEqual(new Date("2026-12-16T08:20:00.000Z"));
  });

  it("A228 — un événement déjà historisé (même identifiant) n'est pas recopié", async () => {
    prismaMock.chargeStatementDeliveryEvent.findMany.mockResolvedValue([{ deliveryId: "delivery-1" }] as never);
    verify.mockReturnValue({
      type: "email.delivered",
      created_at: "2026-12-16T08:20:00.000Z",
      data: { email_id: "email-123" },
    });

    await POST(request({}));

    expect(prismaMock.chargeStatementDeliveryEvent.createMany).not.toHaveBeenCalled();
  });

  it("A229 — email.failed et email.suppressed passent le décompte en « Échec »", async () => {
    rows[0].status = "SENT";
    rows[0].lastEventAt = null;
    verify.mockReturnValue({
      type: "email.suppressed",
      created_at: "2026-12-16T08:01:00.000Z",
      data: { email_id: "email-123", suppressed: { message: "Adresse rejetée", type: "OnAccountSuppressionList" } },
    });

    const response = await POST(request({}));

    expect(response.status).toBe(200);
    expect(applyResendDeliveryEvent).toHaveBeenCalled();
    expect(rows[0].status).toBe("FAILED");
    expect(prismaMock.chargeStatementDeliveryEvent.createMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: [expect.objectContaining({ eventType: "email.suppressed" })] }),
    );
  });

  it("A230 — un événement immédiat retrouve le décompte par son tag avant le rattachement de l'identifiant", async () => {
    const { matchesWhere } = await import("@/test/fake-rows");
    rows[0] = { id: "delivery-1", provider: "resend", providerMessageId: null, status: "SENDING", lastEventAt: null, deliveredAt: null };
    prismaMock.chargeStatementDelivery.findMany.mockImplementation((async (args: { where: Record<string, unknown> }) =>
      rows.filter((row) => matchesWhere(row, args.where)).map((row) => ({ id: row.id }))) as never);
    verify.mockReturnValue({
      type: "email.delivered",
      created_at: "2026-12-16T08:00:01.000Z",
      data: { email_id: "email-777", tags: { mygestia_charge_delivery: "delivery-1" } },
    });

    await POST(request({}));

    expect(rows[0]).toMatchObject({ status: "DELIVERED", providerMessageId: "email-777" });
  });
});
