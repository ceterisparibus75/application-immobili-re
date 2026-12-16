import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prismaMock } from "@/test/mocks/prisma";

const { findDueInboundAttachments, importInboundAttachment, notifyInboundImported } = vi.hoisted(() => ({
  findDueInboundAttachments: vi.fn(),
  importInboundAttachment: vi.fn(),
  notifyInboundImported: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/env", () => ({ env: process.env }));
vi.mock("@/lib/supplier-inbound-import", () => ({
  createInboundImportDeps: vi.fn(() => ({})),
  findDueInboundAttachments,
  importInboundAttachment,
  notifyInboundImported,
}));

import { GET } from "./route";

function request(secret = "cron-secret") {
  return new NextRequest("http://localhost/api/cron/supplier-inbound-retry", { headers: { authorization: `Bearer ${secret}` } });
}

describe("GET /api/cron/supplier-inbound-retry (A225 — reprise automatique)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.CRON_SECRET = "cron-secret";
  });

  it("refuse un appel sans le secret", async () => {
    expect((await GET(request("mauvais"))).status).toBe(401);
  });

  it("reprend les pièces dues et prévient la société des factures importées", async () => {
    findDueInboundAttachments.mockResolvedValue(["sia-1", "sia-2"]);
    importInboundAttachment
      .mockResolvedValueOnce({ id: "sia-1", status: "IMPORTED", invoiceId: "inv-1", imported: true })
      .mockResolvedValueOnce({ id: "sia-2", status: "ERROR", error: "HTTP 503", imported: false });
    prismaMock.supplierInboundAttachment.findUnique.mockResolvedValue({ societyId: "soc-1" } as never);
    prismaMock.supplierInboxConfig.findMany.mockResolvedValue([
      { societyId: "soc-1", inboxEmail: "factures-abc@inbox.mygestia.immo", notifyEmails: ["gestion@cabinet.test"] },
    ] as never);

    const response = await GET(request());

    expect(await response.json()).toEqual({ success: true, total: 2, imported: 1, failed: 1 });
    expect(notifyInboundImported).toHaveBeenCalledWith(
      expect.objectContaining({ count: 1, notifyEmails: ["gestion@cabinet.test"] }),
    );
  });
});
