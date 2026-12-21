import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prismaMock } from "@/test/mocks/prisma";

/**
 * Scénarios de l'audit Codex du 16/12/2026 (A224, A226, A227) : réception
 * automatique des factures fournisseurs par courriel.
 */

const { verify, attachmentsList, attachmentsGet, sendEmail, upload, fetchMock } = vi.hoisted(() => ({
  verify: vi.fn(),
  attachmentsList: vi.fn(),
  attachmentsGet: vi.fn(),
  sendEmail: vi.fn().mockResolvedValue({ data: { id: "notif-1" }, error: null }),
  upload: vi.fn().mockResolvedValue({ data: { path: "x" }, error: null }),
  fetchMock: vi.fn(),
}));

vi.mock("@/lib/env", () => ({ env: process.env }));
vi.mock("@/lib/webhook-rate-limit", () => ({ enforceWebhookRateLimit: vi.fn().mockResolvedValue(null) }));
vi.mock("svix", () => ({
  Webhook: vi.fn().mockImplementation(function Webhook() {
    return { verify };
  }),
}));
vi.mock("resend", () => ({
  Resend: vi.fn().mockImplementation(function Resend() {
    return {
      emails: {
        send: sendEmail,
        receiving: { attachments: { list: attachmentsList, get: attachmentsGet } },
      },
    };
  }),
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({ storage: { from: vi.fn(() => ({ upload })) } })),
}));

import { POST } from "./route";
import { installInboundStore, type InboundRow } from "@/test/inbound-store";

let inboundRows: InboundRow[] = [];

const PDF = Buffer.from("%PDF-1.7\n1 0 obj\n");

function request(): NextRequest {
  return new NextRequest("http://localhost/api/webhooks/email-inbound", {
    method: "POST",
    body: "{}",
    headers: {
      "svix-id": "msg_1",
      "svix-timestamp": String(Math.floor(Date.now() / 1000)),
      "svix-signature": "v1,signature",
    },
  });
}

function receivedEvent(data: Record<string, unknown>) {
  return {
    type: "email.received",
    created_at: "2026-12-16T08:00:00.000Z",
    data: {
      email_id: "email-1",
      from: "Fournisseur <compta@fournisseur.test>",
      to: ["factures-abc@inbox.mygestia.immo"],
      cc: [],
      bcc: [],
      subject: "Vos factures",
      attachments: [],
      ...data,
    },
  };
}

function pdfResponse(content: Buffer = PDF) {
  return { ok: true, status: 200, arrayBuffer: async () => content.buffer.slice(content.byteOffset, content.byteOffset + content.length) };
}

async function replayAfterReview() {
  expect((await POST(request())).status).toBe(200);
  expect(fetchMock).not.toHaveBeenCalled();
  expect(inboundRows.length).toBeGreaterThan(0);
  for (const row of inboundRows) {
    expect(row.senderReviewRequired).toBe(true);
    row.senderReviewRequired = false; // validation administrative simulée
  }
  return POST(request());
}

describe("POST /api/webhooks/email-inbound — scénarios de réception", () => {
  beforeEach(() => {
    prismaMock.supplierInboxConfig.findUnique.mockResolvedValue({
      isActive:true, inboxEmail:"factures-abc@inbox.mygestia.immo", trustedSenders:["compta@fournisseur.test"]
    } as never);
    vi.clearAllMocks();
    process.env.RESEND_WEBHOOK_SECRET = "whsec_test";
    process.env.RESEND_API_KEY = "re_test";
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://supabase.test";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role";
    delete process.env.AUTH_URL;
    delete process.env.CRON_SECRET;
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockResolvedValue(pdfResponse());
    upload.mockResolvedValue({ data: { path: "x" }, error: null });
    prismaMock.supplierInboxConfig.findFirst.mockResolvedValue({
      id: "inbox-1",
      societyId: "soc-1",
      inboxEmail: "factures-abc@inbox.mygestia.immo",
      isActive: true,
      notifyEmails: [],
    } as never);
    prismaMock.supplierInboxConfig.findMany.mockResolvedValue([
      { id: "inbox-1", societyId: "soc-1", inboxEmail: "factures-abc@inbox.mygestia.immo", isActive: true, notifyEmails: [] },
    ] as never);
    inboundRows = installInboundStore();
    prismaMock.supplierInvoice.findFirst.mockResolvedValue(null);
    prismaMock.supplierInvoice.create.mockImplementation((async (args: { data: { reference: string } }) => ({
      id: `inv-${args.data.reference}`,
    })) as never);
  });

  it("exige une revue même pour une adresse connue sans preuve du domaine", async () => {
    verify.mockReturnValue(receivedEvent({attachments:[{id:"att-1",filename:"f.pdf",content_type:"application/pdf",content_disposition:"attachment",content_id:null}]}));
    expect((await POST(request())).status).toBe(200);
    expect(prismaMock.supplierInboundAttachment.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({senderReviewRequired:true})
    }));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("A224 — deux PDF « facture.pdf » dans le même courriel donnent deux factures distinctes", async () => {
    verify.mockReturnValue(
      receivedEvent({
        attachments: [
          { id: "att-1", filename: "facture.pdf", content_type: "application/pdf", content_disposition: "attachment", content_id: null },
          { id: "att-2", filename: "facture.pdf", content_type: "application/pdf", content_disposition: "attachment", content_id: null },
        ],
      }),
    );
    attachmentsList.mockResolvedValue({
      data: {
        object: "list",
        has_more: false,
        data: [
          { id: "att-1", filename: "facture.pdf", content_type: "application/pdf", download_url: "https://dl.test/att-1", size: 10 },
          { id: "att-2", filename: "facture.pdf", content_type: "application/pdf", download_url: "https://dl.test/att-2", size: 10 },
        ],
      },
      error: null,
    });

    const response = await replayAfterReview();

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledWith("https://dl.test/att-1");
    expect(fetchMock).toHaveBeenCalledWith("https://dl.test/att-2");
    expect(prismaMock.supplierInvoice.create).toHaveBeenCalledTimes(2);
    const created = prismaMock.supplierInvoice.create.mock.calls.map((call) => call[0].data);
    expect(new Set(created.map((data) => data.reference)).size).toBe(2);
    expect(new Set(created.map((data) => data.storagePath)).size).toBe(2);
    const uploadedPaths = upload.mock.calls.map((call) => call[0]);
    expect(new Set(uploadedPaths).size).toBe(2);
    expect(uploadedPaths[0]).toContain("att-1");
    expect(uploadedPaths[1]).toContain("att-2");
  });

  it("A226 — la boîte configurée est reconnue même en copie, après un autre destinataire", async () => {
    verify.mockReturnValue(
      receivedEvent({
        to: ["Comptable <comptable@cabinet.test>"],
        cc: ["Factures <Factures-ABC@inbox.mygestia.immo>"],
        attachments: [
          { id: "att-1", filename: "f.pdf", content_type: "application/pdf", content_disposition: "attachment", content_id: null },
        ],
      }),
    );
    attachmentsList.mockResolvedValue({
      data: { object: "list", has_more: false, data: [{ id: "att-1", filename: "f.pdf", content_type: "application/pdf", download_url: "https://dl.test/att-1", size: 10 }] },
      error: null,
    });

    const response = await replayAfterReview();

    expect(response.status).toBe(200);
    const where = prismaMock.supplierInboxConfig.findMany.mock.calls[0][0]?.where as { inboxEmail: { in: string[] } };
    expect(where.inboxEmail.in).toContain("factures-abc@inbox.mygestia.immo");
    expect(where.inboxEmail.in).toContain("comptable@cabinet.test");
    expect(prismaMock.supplierInvoice.create).toHaveBeenCalledTimes(1);
  });

  it("A227 — un PDF sans nom de fichier est importé sous un nom par défaut, reconnu par son type ou ses premiers octets", async () => {
    verify.mockReturnValue(
      receivedEvent({
        attachments: [
          { id: "att-1", filename: null, content_type: "application/pdf", content_disposition: "attachment", content_id: null },
          { id: "att-2", filename: null, content_type: "application/octet-stream", content_disposition: "attachment", content_id: null },
          { id: "att-3", filename: null, content_type: "application/octet-stream", content_disposition: "attachment", content_id: null },
        ],
      }),
    );
    attachmentsList.mockResolvedValue({
      data: {
        object: "list",
        has_more: false,
        data: [
          { id: "att-1", content_type: "application/pdf", download_url: "https://dl.test/att-1", size: 10 },
          { id: "att-2", content_type: "application/octet-stream", download_url: "https://dl.test/att-2", size: 10 },
          { id: "att-3", content_type: "application/octet-stream", download_url: "https://dl.test/att-3", size: 10 },
        ],
      },
      error: null,
    });
    fetchMock.mockImplementation(async (url: string) =>
      url.endsWith("att-3") ? pdfResponse(Buffer.from("PK\u0003\u0004 archive zip")) : pdfResponse(),
    );

    const response = await replayAfterReview();

    expect(response.status).toBe(200);
    const names = prismaMock.supplierInvoice.create.mock.calls.map((call) => call[0].data.fileName);
    expect(names).toEqual(["piece-jointe-1.pdf", "piece-jointe-2.pdf"]);
  });

  it("A225 — un échec de téléchargement est enregistré en erreur avec son motif, puis repris sans doublon", async () => {
    verify.mockReturnValue(
      receivedEvent({
        attachments: [
          { id: "att-1", filename: "facture.pdf", content_type: "application/pdf", content_disposition: "attachment", content_id: null },
        ],
      }),
    );
    attachmentsList.mockResolvedValue({
      data: { object: "list", has_more: false, data: [{ id: "att-1", filename: "facture.pdf", content_type: "application/pdf", download_url: "https://dl.test/att-1", size: 10 }] },
      error: null,
    });
    fetchMock.mockResolvedValueOnce({ ok: false, status: 503, arrayBuffer: async () => new ArrayBuffer(0) });

    const response = await replayAfterReview();

    // Accusé de réception 200 seulement parce que la pièce est enregistrée et sera reprise.
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, received: 0, errors: 1 });
    expect(prismaMock.supplierInvoice.create).not.toHaveBeenCalled();
    expect(inboundRows).toHaveLength(1);
    expect(inboundRows[0]).toMatchObject({ status: "ERROR", attempts: 1, emailId: "email-1", attachmentKey: "att-1" });
    expect(String(inboundRows[0].lastError)).toContain("HTTP 503");

    // Webhook rejoué par Resend : même ligne, puis import réussi.
    const replay = await POST(request());
    expect(replay.status).toBe(200);
    expect(inboundRows).toHaveLength(1);
    expect(inboundRows[0]).toMatchObject({ status: "IMPORTED", attempts: 2 });
    expect(prismaMock.supplierInvoice.create).toHaveBeenCalledTimes(1);

    // Troisième passage : plus rien à importer.
    await POST(request());
    expect(prismaMock.supplierInvoice.create).toHaveBeenCalledTimes(1);
  });

  it("A225 — base indisponible à l'enregistrement : 500 pour que Resend renvoie le courriel", async () => {
    verify.mockReturnValue(
      receivedEvent({
        attachments: [
          { id: "att-1", filename: "facture.pdf", content_type: "application/pdf", content_disposition: "attachment", content_id: null },
        ],
      }),
    );
    prismaMock.supplierInboundAttachment.upsert.mockRejectedValue(new Error("connexion perdue"));

    const response = await POST(request());

    expect(response.status).toBe(500);
  });
});
