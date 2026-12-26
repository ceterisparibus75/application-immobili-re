import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

vi.mock("@/lib/webhook-rate-limit", () => ({ enforceWebhookRateLimit: async () => null }));
vi.mock("@/lib/env", () => ({ env: process.env }));
const { archiveSignedDocument } = vi.hoisted(() => ({ archiveSignedDocument: vi.fn() }));
vi.mock("@/lib/signature-archive", () => ({ archiveSignedDocument }));
vi.mock("@/lib/after-response", () => ({
  runAfterResponse: (_label: string, task: () => Promise<unknown>) => void task(),
}));

import { POST } from "./route";

const syncRoom = vi.hoisted(() => vi.fn());
vi.mock("@/lib/dataroom-envelope", () => ({ DATAROOM_FIELD: "room-id", syncEnvelopeEvent: syncRoom }));
const roomId = "abcdeabc-1234-1234-1234-123456789abc";
const WEBHOOK_SECRET = "docusign_webhook_secret";

function sign(rawBody: string) {
  return createHmac("sha256", WEBHOOK_SECRET).update(Buffer.from(rawBody)).digest("base64");
}

function webhookRequest(payload: unknown, signature?: string) {
  const rawBody = JSON.stringify({ generatedDateTime: new Date(Date.now()).toISOString(), ...payload as object });
  return rawRequest(rawBody, signature ?? sign(rawBody));
}

function rawRequest(rawBody: string, signature: string) {
  return new Request("http://localhost/api/webhooks/docusign", {
    method: "POST",
    body: rawBody,
    headers: { "X-DocuSign-Signature-1": signature },
  }) as never;
}

describe("POST /api/webhooks/docusign", () => {
  beforeEach(() => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-15T11:00:00Z"));
    vi.clearAllMocks();
    prismaMock.verificationToken.createMany.mockResolvedValue({ count: 1 });
    process.env.DOCUSIGN_WEBHOOK_SECRET = WEBHOOK_SECRET;
    prismaMock.signatureRequest.findUnique.mockResolvedValue(null);
    prismaMock.signatureRequest.update.mockResolvedValue({} as never);
    prismaMock.signatureRequest.updateMany.mockResolvedValue({ count: 1 } as never);
    archiveSignedDocument.mockResolvedValue({ status: "archived", documentId: "doc-1" });
    prismaMock.auditLog.create.mockResolvedValue({} as never);
  });

  it("retourne 401 si la signature est absente ou invalide", async () => {
    const missingSignature = await POST(
      new Request("http://localhost/api/webhooks/docusign", {
        method: "POST",
        body: "{}",
      }) as never
    );
    expect(missingSignature.status).toBe(401);

    const invalidSignature = await POST(webhookRequest({}, "bad-signature"));
    expect(invalidSignature.status).toBe(401);
  });

  it("retourne 400 si le JSON est invalide apres validation de signature", async () => {
    const rawBody = "{bad-json";
    const response = await POST(rawRequest(rawBody, sign(rawBody)));
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body).toEqual({ error: "Invalid JSON" });
  });

  it("reprend une notification NDA sans résumé après indisponibilité", async () => {
    syncRoom.mockRejectedValueOnce(new Error()).mockResolvedValueOnce({});
    const data = { envelopeId: roomId };
    expect((await POST(webhookRequest({ data }))).status).toBe(503);
    expect(prismaMock.verificationToken.deleteMany).toHaveBeenCalledOnce();
    expect((await POST(webhookRequest({ data }))).status).toBe(200);
    expect(prismaMock.verificationToken.update).toHaveBeenCalledOnce();
    expect(prismaMock.signatureRequest.findUnique).not.toHaveBeenCalled();
  });

  it("écarte une ancienne livraison NDA avant synchronisation", async () => {
    const req = webhookRequest({ generatedDateTime: "2020-01-01T00:00:00Z", data: { envelopeId: roomId } });
    expect((await POST(req)).status).toBe(400);
    expect(syncRoom).not.toHaveBeenCalled();
  });

  it("transmet la corrélation NDA sans modifier un bail", async () => {
    syncRoom.mockResolvedValueOnce({});
    const envelopeSummary = { envelopeId: roomId, status: "completed",
      customFields: { textCustomFields: [{ name: "room-id", value: "ref" }] } };
    expect((await POST(webhookRequest({ data: { envelopeSummary } }))).status).toBe(200);
    expect(syncRoom).toHaveBeenCalledWith(roomId, "ref");
    expect(prismaMock.signatureRequest.updateMany).not.toHaveBeenCalled();
  });

  it("libère une enveloppe encore absente pour une nouvelle livraison", async () => {
    const response = await POST(webhookRequest({ data: {
      envelopeSummary: { envelopeId: "env-before", status: "completed" },
    } }));
    expect(response.status).toBe(503);
    expect(prismaMock.verificationToken.deleteMany).toHaveBeenCalledOnce();
    expect(prismaMock.verificationToken.update).not.toHaveBeenCalled();
  });

  it("ignore proprement une enveloppe inconnue", async () => {
    const response = await POST(
      webhookRequest({
        generatedDateTime: new Date(Date.now() - 600_000).toISOString(),
        data: {
          envelopeSummary: {
            envelopeId: "env-unknown",
            status: "completed",
          },
        },
      })
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({ ok: true });
    expect(prismaMock.signatureRequest.update).not.toHaveBeenCalled();
  });

  it("marque une demande comme signee et ecrit l'audit", async () => {
    prismaMock.signatureRequest.findUnique.mockResolvedValue({
      id: "signature-1",
      societyId: "soc-1",
      status: "DELIVERED",
    } as never);

    const response = await POST(
      webhookRequest({
        data: {
          envelopeSummary: {
            envelopeId: "env-1",
            status: "completed",
            completedDateTime: "2026-04-26T10:00:00.000Z",
          },
        },
      })
    );

    expect(response.status).toBe(200);
    expect(prismaMock.signatureRequest.updateMany).toHaveBeenCalledWith({
      where: { id: "signature-1", status: { in: ["CREATING", "FAILED", "SENT", "DELIVERED"] },
        OR: [{ statusEventAt: null }, { statusEventAt: { lte: new Date(Date.now()) } }] },
      data: expect.objectContaining({
        status: "COMPLETED",
        signedAt: new Date("2026-04-26T10:00:00.000Z"),
      }),
    });
    expect(archiveSignedDocument).toHaveBeenCalledWith("signature-1");
    expect(prismaMock.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        societyId: "soc-1",
        userId: undefined,
        action: "UPDATE",
        entity: "SignatureRequest",
        entityId: "signature-1",
        details: { envelopeId: "env-1", status: "COMPLETED" },
      }),
    });
  });

  // ─── Audit Codex A126 : transitions monotones ───────────────────────────────

  it("A126 : une notification DELIVERED tardive ne fait pas régresser une signature terminée", async () => {
    // Base simulée : la mise à jour conditionnelle ne s'applique qu'aux statuts autorisés.
    const row = { id: "signature-1", societyId: "soc-1", status: "SENT" as string, signedAt: null as Date | null };
    prismaMock.signatureRequest.findUnique.mockImplementation((async () => ({ ...row })) as never);
    prismaMock.signatureRequest.updateMany.mockImplementation((async (args: {
      where: { status: { in: string[] } };
      data: { status: string; signedAt?: Date };
    }) => {
      if (!args.where.status.in.includes(row.status)) return { count: 0 };
      row.status = args.data.status;
      if (args.data.signedAt) row.signedAt = args.data.signedAt;
      return { count: 1 };
    }) as never);

    await POST(webhookRequest({
      generatedDateTime: "2026-12-15T10:05:00Z",
      data: { envelopeSummary: { envelopeId: "env-1", status: "completed", completedDateTime: "2026-12-15T10:05:00Z" } },
    }));
    expect(row.status).toBe("COMPLETED");

    const late = await POST(webhookRequest({
      generatedDateTime: "2026-12-15T10:01:00Z",
      data: { envelopeSummary: { envelopeId: "env-1", status: "delivered" } },
    }));
    expect(late.status).toBe(200);
    expect(row.status).toBe("COMPLETED");
    expect(row.signedAt).toEqual(new Date("2026-12-15T10:05:00Z"));
    expect(prismaMock.auditLog.create).toHaveBeenLastCalledWith({
      data: expect.objectContaining({
        details: expect.objectContaining({ status: "DELIVERED", ignored: expect.stringContaining("ignorée") }),
      }),
    });
  });

  it("A126 : ignore une notification plus ancienne que la dernière appliquée", async () => {
    prismaMock.signatureRequest.findUnique.mockResolvedValue({ id: "signature-1", societyId: "soc-1", status: "SENT" } as never);
    await POST(webhookRequest({
      generatedDateTime: "2026-12-15T10:01:00Z",
      data: { envelopeSummary: { envelopeId: "env-1", status: "delivered" } },
    }));
    expect(prismaMock.signatureRequest.updateMany).toHaveBeenCalledWith({
      where: {
        id: "signature-1",
        status: { in: ["CREATING", "FAILED", "SENT"] },
        OR: [{ statusEventAt: null }, { statusEventAt: { lte: new Date("2026-12-15T10:01:00Z") } }],
      },
      data: expect.objectContaining({ status: "DELIVERED", statusEventAt: new Date("2026-12-15T10:01:00Z") }),
    });
  });

  it("A126 : un statut inconnu ne change rien et est journalisé", async () => {
    prismaMock.signatureRequest.findUnique.mockResolvedValue({ id: "signature-1", societyId: "soc-1", status: "COMPLETED" } as never);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const response = await POST(webhookRequest({
      data: { envelopeSummary: { envelopeId: "env-1", status: "authoritativecopy" } },
    }));

    expect(response.status).toBe(200);
    expect(prismaMock.signatureRequest.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.signatureRequest.update).not.toHaveBeenCalled();
    expect(prismaMock.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        details: expect.objectContaining({ status: "authoritativecopy", ignored: "statut DocuSign inconnu" }),
      }),
    });
    warn.mockRestore();
  });

  it("A127 : rattache par l'identifiant de corrélation une enveloppe envoyée mais non enregistrée", async () => {
    prismaMock.signatureRequest.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: "sig-local", societyId: "soc-1", status: "CREATING" } as never);

    await POST(webhookRequest({
      data: {
        envelopeSummary: {
          envelopeId: "env-orpheline",
          status: "sent",
          customFields: { textCustomFields: [{ name: "mygestiaSignatureRequestId", value: "sig-local" }] },
        },
      },
    }));

    // A557 : enveloppe, SENT et effacement de l'erreur en une seule écriture.
    expect(prismaMock.signatureRequest.updateMany).toHaveBeenNthCalledWith(1, {
      where: { id: "sig-local", envelopeId: null, status: { in: ["CREATING", "FAILED"] } },
      data: { envelopeId: "env-orpheline", status: "SENT", sendError: null, statusCheckFailures: 0, statusCheckNextAt: null, statusUnavailableSince: null },
    });
    expect(prismaMock.signatureRequest.updateMany).toHaveBeenNthCalledWith(2, expect.objectContaining({
      where: expect.objectContaining({ id: "sig-local" }),
      data: expect.objectContaining({ status: "SENT" }),
    }));
  });
});
