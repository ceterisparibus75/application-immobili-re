import { describe, expect, it, vi, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { Webhook } from "svix";

vi.mock("resend", () => ({
  Resend: vi.fn(),
}));

vi.mock("@/lib/env", () => ({ env: process.env }));

import { POST } from "./route";

describe("POST /api/webhooks/email-inbound", () => {
  afterEach(() => {
    delete process.env.RESEND_WEBHOOK_SECRET;
    delete process.env.RESEND_INBOUND_WEBHOOK_SECRET;
  });

  it("échoue fermé si le secret webhook Resend est absent", async () => {
    const res = await POST(
      new NextRequest("http://localhost/api/webhooks/email-inbound", {
        method: "POST",
        body: JSON.stringify({ type: "email.received", data: {} }),
      })
    );

    expect(res.status).toBe(500);
  });

  it("rejette un webhook signé de façon invalide", async () => {
    process.env.RESEND_WEBHOOK_SECRET = "whsec_test_secret";

    const res = await POST(
      new NextRequest("http://localhost/api/webhooks/email-inbound", {
        method: "POST",
        body: JSON.stringify({ type: "email.received", data: {} }),
        headers: {
          "svix-id": "msg_test",
          "svix-timestamp": String(Math.floor(Date.now() / 1000)),
          "svix-signature": "v1,invalid",
        },
      })
    );

    expect(res.status).toBe(401);
  });

  describe("secret du webhook de réception (RESEND_INBOUND_WEBHOOK_SECRET)", () => {
    // Secrets Svix au format attendu (« whsec_ » + base64).
    const INBOUND_SECRET = `whsec_${Buffer.from("secret-reception-0123456789abcdef").toString("base64")}`;
    const DELIVERY_SECRET = `whsec_${Buffer.from("secret-distribution-0123456789ab").toString("base64")}`;

    // Événement signé valide mais sans traitement (type autre que
    // email.received) : la route répond 200 sans toucher à la base.
    function signedRequest(secret: string): NextRequest {
      const body = JSON.stringify({ type: "email.delivered", created_at: new Date().toISOString(), data: {} });
      const msgId = "msg_signed";
      const timestamp = new Date();
      const signature = new Webhook(secret).sign(msgId, timestamp, body);
      return new NextRequest("http://localhost/api/webhooks/email-inbound", {
        method: "POST",
        body,
        headers: {
          "svix-id": msgId,
          "svix-timestamp": String(Math.floor(timestamp.getTime() / 1000)),
          "svix-signature": signature,
        },
      });
    }

    it("accepte une signature faite avec le secret de réception", async () => {
      process.env.RESEND_INBOUND_WEBHOOK_SECRET = INBOUND_SECRET;
      process.env.RESEND_WEBHOOK_SECRET = DELIVERY_SECRET;

      const res = await POST(signedRequest(INBOUND_SECRET));

      expect(res.status).toBe(200);
    });

    it("refuse une signature faite avec le secret des événements de distribution quand le secret de réception est défini", async () => {
      process.env.RESEND_INBOUND_WEBHOOK_SECRET = INBOUND_SECRET;
      process.env.RESEND_WEBHOOK_SECRET = DELIVERY_SECRET;

      const res = await POST(signedRequest(DELIVERY_SECRET));

      expect(res.status).toBe(401);
    });

    it("se rabat sur RESEND_WEBHOOK_SECRET quand le secret de réception est absent", async () => {
      process.env.RESEND_WEBHOOK_SECRET = DELIVERY_SECRET;

      const accepted = await POST(signedRequest(DELIVERY_SECRET));
      const refused = await POST(signedRequest(INBOUND_SECRET));

      expect(accepted.status).toBe(200);
      expect(refused.status).toBe(401);
    });

    it("échoue fermé (500) quand aucun des deux secrets n'est défini", async () => {
      const res = await POST(signedRequest(INBOUND_SECRET));

      expect(res.status).toBe(500);
    });
  });
});
