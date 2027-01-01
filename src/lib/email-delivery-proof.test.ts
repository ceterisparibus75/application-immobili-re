import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import {
  createEmailDeliveryProof,
  applyResendDeliveryEvent,
  fillReservedEmailDeliveryProof,
  markEmailDeliveryProofSent,
} from "./email-delivery-proof";
import { EMAIL_PROOF_RESERVATION_SUBJECT } from "./email-delivery-proof-filters";

describe("email-delivery-proof", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.emailDeliveryProof.create.mockResolvedValue({ id: "proof-1" } as never);
    prismaMock.emailDeliveryProof.findMany.mockResolvedValue([{ id: "proof-1" }] as never);
    prismaMock.emailDeliveryProof.updateMany.mockResolvedValue({ count: 1 } as never);
  });

  it("crée une preuve d'envoi avec empreintes HTML et pièce jointe", async () => {
    const proof = await createEmailDeliveryProof({
      societyId: "soc-1",
      sentById: "user-1",
      entityType: "INVOICE",
      entityId: "invoice-1",
      invoiceId: "invoice-1",
      tenantId: "tenant-1",
      recipientEmail: "tenant@example.test",
      recipientName: "Jean Dupont",
      subject: "Facture F-2026-001",
      html: "<p>Bonjour</p>",
      providerMessageId: "email-123",
      attachments: [{ filename: "facture.pdf", content: Buffer.from("pdf") }],
      evidence: { route: "invoice.send-email" },
    });

    expect(proof.id).toBe("proof-1");
    expect(prismaMock.emailDeliveryProof.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        societyId: "soc-1",
        sentById: "user-1",
        entityType: "INVOICE",
        entityId: "invoice-1",
        invoiceId: "invoice-1",
        recipientEmail: "tenant@example.test",
        subject: "Facture F-2026-001",
        provider: "resend",
        providerMessageId: "email-123",
        status: "SENT",
        htmlSnapshot: "<p>Bonjour</p>",
        htmlSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
        attachmentFileName: "facture.pdf",
        attachmentSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
        attachmentSizeBytes: 3,
      }),
    });
  });

  it("applique un événement Resend livré et historise le payload", async () => {
    const result = await applyResendDeliveryEvent({
      providerEventId: "evt-1",
      event: {
        type: "email.delivered",
        created_at: "2026-05-04T08:00:00.000Z",
        data: { email_id: "email-123" },
      },
    });

    expect(result).toEqual({ matched: 1, applied: 1 });
    expect(prismaMock.emailDeliveryProof.updateMany).toHaveBeenCalledWith({
      where: {
        id: { in: ["proof-1"] },
        status: { in: ["SENDING", "SENT", "DELIVERY_DELAYED"] },
        OR: [{ lastEventAt: null }, { lastEventAt: { lte: new Date("2026-05-04T08:00:00.000Z") } }],
      },
      data: expect.objectContaining({
        status: "DELIVERED",
        deliveredAt: new Date("2026-05-04T08:00:00.000Z"),
        lastEventAt: new Date("2026-05-04T08:00:00.000Z"),
        lastEventType: "email.delivered",
      }),
    });
    expect(prismaMock.emailDeliveryEvent.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          proofId: "proof-1",
          providerEventId: "evt-1",
          eventType: "email.delivered",
          occurredAt: new Date("2026-05-04T08:00:00.000Z"),
          payload: expect.objectContaining({
            _mygestia: expect.objectContaining({
              payloadSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
            }),
          }),
        }),
      ],
      skipDuplicates: true,
    });
  });
});

describe("email-delivery-proof — événements dans le désordre et échecs (A228, A229)", () => {
  type ProofRow = Record<string, unknown> & { id: string; status: string };
  let rows: ProofRow[];

  beforeEach(async () => {
    vi.clearAllMocks();
    const { fakeUpdateMany } = await import("@/test/fake-rows");
    rows = [
      {
        id: "proof-1",
        status: "DELIVERED",
        deliveredAt: new Date("2026-12-16T08:20:00.000Z"),
        lastEventAt: new Date("2026-12-16T08:20:00.000Z"),
        lastEventType: "email.delivered",
        deliveryDelayedAt: null,
        errorMessage: null,
      },
    ];
    prismaMock.emailDeliveryProof.findMany.mockResolvedValue([{ id: "proof-1" }] as never);
    prismaMock.emailDeliveryProof.updateMany.mockImplementation(fakeUpdateMany(rows) as never);
  });

  it("A228 — un retard de 08 h 15 reçu après la livraison de 08 h 20 ne ramène pas la preuve à « Retardé »", async () => {
    await applyResendDeliveryEvent({
      providerEventId: "evt-retard",
      event: { type: "email.delivery_delayed", created_at: "2026-12-16T08:15:00.000Z", data: { email_id: "email-123" } },
    });

    expect(rows[0].status).toBe("DELIVERED");
    expect(rows[0].lastEventAt).toEqual(new Date("2026-12-16T08:20:00.000Z"));
    // L'événement reste dans l'historique.
    expect(prismaMock.emailDeliveryEvent.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: [expect.objectContaining({ proofId: "proof-1", eventType: "email.delivery_delayed" })],
        skipDuplicates: true,
      }),
    );
  });

  it("A228 — une livraison n'efface pas un rejet (statut terminal), même plus récente", async () => {
    rows[0].status = "BOUNCED";
    rows[0].lastEventAt = new Date("2026-12-16T08:00:00.000Z");
    await applyResendDeliveryEvent({
      providerEventId: "evt-livre",
      event: { type: "email.delivered", created_at: "2026-12-16T09:00:00.000Z", data: { email_id: "email-123" } },
    });
    expect(rows[0].status).toBe("BOUNCED");
  });

  it("A229 — email.failed fait passer la preuve en « Échec » avec le motif et l'historise", async () => {
    rows[0].status = "SENT";
    rows[0].lastEventAt = null;
    const result = await applyResendDeliveryEvent({
      providerEventId: "evt-failed",
      event: {
        type: "email.failed",
        created_at: "2026-12-16T08:01:00.000Z",
        data: { email_id: "email-123", failed: { reason: "reached_daily_quota" } },
      },
    });
    expect(result).toEqual({ matched: 1, applied: 1 });
    expect(rows[0].status).toBe("FAILED");
    expect(String(rows[0].errorMessage)).toContain("reached_daily_quota");
    expect(prismaMock.emailDeliveryEvent.createMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: [expect.objectContaining({ eventType: "email.failed" })] }),
    );
  });

  it("A229 — email.suppressed fait passer la preuve en « Échec » (rien n'est parti)", async () => {
    rows[0].status = "SENT";
    rows[0].lastEventAt = null;
    await applyResendDeliveryEvent({
      providerEventId: "evt-suppressed",
      event: {
        type: "email.suppressed",
        created_at: "2026-12-16T08:01:00.000Z",
        data: { email_id: "email-123", suppressed: { message: "Adresse précédemment rejetée", type: "OnAccountSuppressionList" } },
      },
    });
    expect(rows[0].status).toBe("FAILED");
    expect(String(rows[0].errorMessage)).toContain("liste de suppression");
  });
});

describe("email-delivery-proof — événement immédiat (A230)", () => {
  it("un événement reçu avant le rattachement de l'identifiant Resend retrouve la preuve par son tag", async () => {
    vi.clearAllMocks();
    const { fakeUpdateMany, matchesWhere } = await import("@/test/fake-rows");
    const rows: Array<Record<string, unknown>> = [
      { id: "proof-9", provider: "resend", providerMessageId: null, status: "SENDING", lastEventAt: null, deliveredAt: null },
    ];
    prismaMock.emailDeliveryProof.findMany.mockImplementation((async (args: { where: Record<string, unknown> }) =>
      rows.filter((row) => matchesWhere(row, args.where)).map((row) => ({ id: row.id }))) as never);
    prismaMock.emailDeliveryProof.updateMany.mockImplementation(fakeUpdateMany(rows) as never);

    const result = await applyResendDeliveryEvent({
      providerEventId: "evt-immediat",
      event: {
        type: "email.delivered",
        created_at: "2026-12-16T08:00:01.000Z",
        data: { email_id: "email-999", tags: { mygestia_proof: "proof-9" } },
      },
    });

    expect(result.matched).toBe(1);
    expect(rows[0]).toMatchObject({ status: "DELIVERED", providerMessageId: "email-999" });
  });
});

// Relecture R15 : une réservation ne se complète que si elle a moins de 10 minutes et porte
// encore l'objet provisoire (une réservation périmée a pu être reprise par un autre envoi).
describe("fillReservedEmailDeliveryProof", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-09-10T10:00:00Z"));
  });
  afterEach(() => vi.useRealTimers());

  it("condition : en cours d'envoi, sans identifiant, objet provisoire, créée il y a moins de 10 minutes", async () => {
    prismaMock.emailDeliveryProof.updateMany.mockResolvedValue({ count: 1 } as never);
    expect(await fillReservedEmailDeliveryProof("res-1", { recipientEmail: "a@b.fr", subject: "Révision", html: "<p>x</p>" })).toBe(true);
    expect(prismaMock.emailDeliveryProof.updateMany.mock.calls[0][0].where).toEqual({
      id: "res-1",
      status: "SENDING",
      providerMessageId: null,
      subject: EMAIL_PROOF_RESERVATION_SUBJECT,
      createdAt: { gt: new Date("2026-09-10T09:50:00Z") },
    });
  });

  it("réservation périmée (aucune ligne modifiée) : false, rien ne doit partir", async () => {
    prismaMock.emailDeliveryProof.updateMany.mockResolvedValue({ count: 0 } as never);
    expect(await fillReservedEmailDeliveryProof("res-1", { recipientEmail: "a@b.fr", subject: "Révision", html: "<p>x</p>" })).toBe(false);
  });
});

// Relecture R16 (I1, m1) : passage conditionnel à SENT.
describe("markEmailDeliveryProofSent", () => {
  beforeEach(() => vi.clearAllMocks());
  it("renvoie le nombre de preuves passées à SENT par cet appel et efface le motif d'incertitude", async () => {
    prismaMock.emailDeliveryProof.updateMany.mockResolvedValueOnce({ count: 1 } as never);
    expect(await markEmailDeliveryProofSent("pu", "em-1")).toBe(1);
    const call = prismaMock.emailDeliveryProof.updateMany.mock.calls[0][0];
    expect(call.where).toEqual({ id: "pu", status: "SENDING" });
    expect(call.data).toMatchObject({ status: "SENT", providerMessageId: "em-1", errorMessage: null });
    expect(call.data).toHaveProperty("sentAt");
  });
  it("reprise : date d'envoi d'origine conservée ; déjà passée à SENT : 0", async () => {
    prismaMock.emailDeliveryProof.updateMany.mockResolvedValueOnce({ count: 0 } as never).mockResolvedValueOnce({ count: 0 } as never);
    expect(await markEmailDeliveryProofSent("pu", "em-1", { keepSentAt: true })).toBe(0);
    expect(prismaMock.emailDeliveryProof.updateMany.mock.calls[0][0].data).not.toHaveProperty("sentAt");
  });
});

it("partage le verrou et les preuves entre la fiche facture et la route PDF", async () => {
  prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => Promise<unknown>) => fn(prismaMock));
  prismaMock.emailDeliveryProof.findFirst.mockResolvedValueOnce({ id: "ancien" } as never);
  await expect(createEmailDeliveryProof({ societyId: "s", invoiceId: "i", entityType: "RECEIPT",
    subject: "Essai", recipientEmail: "test@example.org", html: "Essai", status: "SENDING" })).rejects.toThrow(/envoi récent/);
  expect(prismaMock.$queryRaw).toHaveBeenCalled();
  expect(prismaMock.emailDeliveryProof.findFirst).toHaveBeenCalledWith(expect.objectContaining({
    where: expect.objectContaining({ societyId: "s", invoiceId: "i", entityType: { in: ["Invoice", "INVOICE", "RECEIPT"] } }),
  }));
  expect(prismaMock.emailDeliveryProof.create).not.toHaveBeenCalled();
});
