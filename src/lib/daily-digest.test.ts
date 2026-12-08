import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const mockEmailsSend = vi.hoisted(() => vi.fn());
vi.mock("resend", () => ({
  Resend: class {
    emails = { send: mockEmailsSend };
  },
}));
vi.mock("@/lib/email-delivery-proof", () => ({ createEmailDeliveryProof: vi.fn().mockResolvedValue({ id: "proof" }) }));

import { buildDailyDigestForUser } from "./daily-digest";
import { sendDailyDigestEmail } from "./email";

const NOW = new Date(2026, 11, 8, 8, 0);

beforeEach(() => {
  mockEmailsSend.mockResolvedValue({ data: { id: "email-1" }, error: null });
  prismaMock.user.findUnique.mockResolvedValue({
    id: "user-1",
    email: "gestion@example.com",
    firstName: "Alice",
    lastName: "Martin",
    name: null,
    isActive: true,
    dailyDigestEnabled: true,
  } as never);
  prismaMock.userSociety.findMany.mockResolvedValue([{ society: { id: "society-1", name: "SCI Test" } }] as never);
  prismaMock.invoice.count.mockResolvedValue(0);
  prismaMock.invoice.findMany.mockResolvedValue([]);
  prismaMock.rentRevision.count.mockResolvedValue(1);
  prismaMock.document.count.mockResolvedValue(0);
  prismaMock.emailDeliveryProof.count.mockResolvedValue(0);
  // 1er appel : baux à échéance ; 2e : révisions bloquées ; 3e : anomalies.
  prismaMock.lease.count.mockResolvedValueOnce(0).mockResolvedValueOnce(2).mockResolvedValueOnce(3);
});

describe("digest quotidien — suivi de l'indexation", () => {
  it("compte les révisions bloquées (hors attente INSEE) et les anomalies de cohérence", async () => {
    const digest = await buildDailyDigestForUser("user-1", NOW);

    expect(digest?.societies[0].revisionChecks).toEqual({ blocked: 2, integrityIssues: 3 });
    expect(digest?.totals.revisionChecksBlocked).toBe(2);
    expect(digest?.totals.revisionIntegrityIssues).toBe(3);
    expect(digest?.totals.grandTotal).toBe(1 + 2 + 3);

    const blockedQuery = prismaMock.lease.count.mock.calls[1][0];
    expect(blockedQuery?.where).toMatchObject({
      societyId: "society-1",
      status: "EN_COURS",
      lastRevisionCheckError: { not: null },
      NOT: [
        { lastRevisionCheckError: { startsWith: "INTEGRITY:" } },
        { lastRevisionCheckError: { startsWith: "INDEX_NOT_PUBLISHED:" } },
      ],
    });
    const integrityQuery = prismaMock.lease.count.mock.calls[2][0];
    expect(integrityQuery?.where).toMatchObject({ lastRevisionCheckError: { contains: "INTEGRITY:" } });
  });

  it("l'email renvoie vers /indices filtré", async () => {
    const digest = await buildDailyDigestForUser("user-1", NOW);
    await sendDailyDigestEmail({
      to: digest!.userEmail,
      recipientName: digest!.userName,
      societies: digest!.societies,
      totals: digest!.totals,
      date: NOW,
    });
    const html: string = mockEmailsSend.mock.calls[0][0].html;
    expect(html).toContain("/indices?filtre=bloquees");
    expect(html).toContain("2</strong> baux dont la révision est bloquée");
    expect(html).toContain("/indices?filtre=anomalies");
    expect(html).toContain("3</strong> baux avec anomalie d'indexation");
  });
});
