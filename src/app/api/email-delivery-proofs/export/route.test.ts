import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { prismaMock } from "@/test/mocks/prisma";

const { requireActiveSocietyRouteContext, createAuditLog } = vi.hoisted(() => ({
  requireActiveSocietyRouteContext: vi.fn(),
  createAuditLog: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/api-society", () => ({ requireActiveSocietyRouteContext }));
vi.mock("@/lib/audit", () => ({ createAuditLog }));

import { GET } from "./route";

describe("GET /api/email-delivery-proofs/export", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireActiveSocietyRouteContext.mockResolvedValue({ societyId: "soc-1", userId: "user-1" });
    prismaMock.emailDeliveryProof.findMany.mockResolvedValue([
      {
        id: "proof-1",
        createdAt: new Date("2026-05-04T10:00:00.000Z"),
        status: "DELIVERED",
        entityType: "INVOICE",
        entityId: "invoice-1",
        recipientEmail: "contact@mtg-groupe.fr",
        recipientName: "MTG Groupe",
        subject: "=SUM(1,2)",
        provider: "resend",
        providerMessageId: "resend-1",
        sentAt: new Date("2026-05-04T10:00:00.000Z"),
        deliveredAt: new Date("2026-05-04T10:01:00.000Z"),
        bouncedAt: null,
        complainedAt: null,
        deliveryDelayedAt: null,
        htmlSha256: "html-hash",
        attachmentSha256: "pdf-hash",
        attachmentStoragePath: "documents/invoice.pdf",
        _count: { events: 1 },
      },
    ] as never);
  });

  it("exporte les preuves filtrées en CSV", async () => {
    const response = await GET(
      new NextRequest(
        "http://localhost/api/email-delivery-proofs/export?status=DELIVERED&type=INVOICE&q=contact%40mtg-groupe.fr&from=2026-05-01&to=2026-05-31",
      ),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("text/csv; charset=utf-8");
    expect(response.headers.get("Content-Disposition")).toContain("preuves-envoi-email");
    expect(prismaMock.emailDeliveryProof.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          societyId: "soc-1",
          status: "DELIVERED",
          entityType: "INVOICE",
          createdAt: expect.objectContaining({
            gte: new Date("2026-05-01T00:00:00.000Z"),
            lte: new Date("2026-05-31T23:59:59.999Z"),
          }),
        }),
      }),
    );

    const csv = await response.text();
    expect(csv).toContain("Statut,Type,Destinataire email");
    expect(csv).toContain("DELIVERED,INVOICE,contact@mtg-groupe.fr");
    expect(csv).toContain(`"'=SUM(1,2)"`);
    expect(csv).toContain("pdf-hash");
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        societyId: "soc-1",
        userId: "user-1",
        action: "EXPORT",
        entity: "EmailDeliveryProof",
      }),
    );
  });

  it("retourne la réponse d'authentification si l'accès société échoue", async () => {
    requireActiveSocietyRouteContext.mockResolvedValue(NextResponse.json({ error: "Non authentifié" }, { status: 401 }));

    const response = await GET(new NextRequest("http://localhost/api/email-delivery-proofs/export"));

    expect(response.status).toBe(401);
  });
});

describe("GET /api/email-delivery-proofs/export — volume (A231)", () => {
  function proofRow(index: number) {
    return {
      id: `proof-${String(index).padStart(5, "0")}`,
      createdAt: new Date(Date.UTC(2026, 4, 1) + index * 1000),
      status: "SENT",
      entityType: "INVOICE",
      entityId: `invoice-${index}`,
      recipientEmail: `locataire${index}@example.test`,
      recipientName: null,
      subject: "Facture",
      provider: "resend",
      providerMessageId: `resend-${index}`,
      sentAt: new Date(Date.UTC(2026, 4, 1)),
      deliveredAt: null,
      bouncedAt: null,
      complainedAt: null,
      deliveryDelayedAt: null,
      htmlSha256: "h",
      attachmentSha256: null,
      attachmentStoragePath: null,
      _count: { events: 0 },
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    requireActiveSocietyRouteContext.mockResolvedValue({ societyId: "soc-1", userId: "user-1" });
  });

  it("exporte les 1 200 preuves de la période, sans s'arrêter à 500", async () => {
    // Ordre de l'export : plus récentes d'abord, puis identifiant.
    const all = Array.from({ length: 1200 }, (_, index) => proofRow(index)).reverse();
    prismaMock.emailDeliveryProof.count.mockResolvedValue(all.length);
    prismaMock.emailDeliveryProof.findMany.mockImplementation((async (args: {
      take?: number;
      skip?: number;
      cursor?: { id: string };
    }) => {
      let start = 0;
      if (args.cursor) start = all.findIndex((row) => row.id === args.cursor!.id) + (args.skip ?? 0);
      return all.slice(start, start + (args.take ?? all.length));
    }) as never);

    const response = await GET(new NextRequest("http://localhost/api/email-delivery-proofs/export?from=2026-05-01&to=2026-05-31"));

    expect(response.status).toBe(200);
    const lines = (await response.text()).trim().split("\n");
    expect(lines).toHaveLength(1 + 1200);
    expect(new Set(lines.slice(1).map((line) => line.split(",")[0])).size).toBe(1200);
    expect(createAuditLog).toHaveBeenCalledWith(expect.objectContaining({ details: expect.objectContaining({ count: 1200 }) }));
  });

  it("au-delà du plafond de sécurité, refuse explicitement au lieu de tronquer", async () => {
    prismaMock.emailDeliveryProof.count.mockResolvedValue(100_001);
    prismaMock.emailDeliveryProof.findMany.mockResolvedValue([proofRow(1)] as never);

    const response = await GET(new NextRequest("http://localhost/api/email-delivery-proofs/export"));

    expect(response.status).toBe(413);
    const body = await response.json();
    expect(body.error.message).toContain("100 001");
    expect(body.error.message).toContain("période");
  });
});
