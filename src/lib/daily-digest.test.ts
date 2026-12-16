import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const mockEmailsSend = vi.hoisted(() => vi.fn());
vi.mock("resend", () => ({
  Resend: class {
    emails = { send: mockEmailsSend };
  },
}));
vi.mock("@/lib/email-delivery-proof", () => ({ createEmailDeliveryProof: vi.fn().mockResolvedValue({ id: "proof" }) }));
vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }));

import { createAuditLog } from "@/lib/audit";
import { buildDailyDigestForUser, recordDigestIndexationSnapshots } from "./daily-digest";
import { buildIndexationCheckSnapshot } from "./digest-indexation-snapshot";
import { sendDailyDigestEmail } from "./email";

// Mardi 8 décembre 2026 (pas de rappel hebdomadaire) / lundi 7 décembre.
const NOW = new Date(2026, 11, 8, 8, 0);
const MONDAY = new Date(2026, 11, 7, 8, 0);

const CHECKED_LEASES = [
  { id: "lease-a", lastRevisionCheckError: "ERROR: indice de base manquant" },
  { id: "lease-b", lastRevisionCheckError: "CAP_MISSING: plafond inconnu\nINTEGRITY: loyer incohérent" },
  { id: "lease-c", lastRevisionCheckError: "INDEX_NOT_PUBLISHED: T3 2026 attendu\nINTEGRITY: chaîne rompue" },
  { id: "lease-d", lastRevisionCheckError: "INTEGRITY: doublon ; indice non publié" },
  { id: "lease-e", lastRevisionCheckError: "INDEX_NOT_PUBLISHED: T2 2026 attendu" },
];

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
  prismaMock.lease.count.mockResolvedValue(0);
  prismaMock.lease.findMany.mockResolvedValue(CHECKED_LEASES as never);
  prismaMock.auditLog.findFirst.mockResolvedValue(null);
});

describe("digest quotidien — suivi de l'indexation", () => {
  it("premier digest : tous les blocages (hors attente INSEE) et anomalies sont signalés", async () => {
    const digest = await buildDailyDigestForUser("user-1", NOW);

    expect(digest?.societies[0].revisionChecks).toEqual({
      blocked: 2,
      integrityIssues: 3,
      blockedTotal: 2,
      integrityTotal: 3,
      weeklyReminder: false,
    });
    expect(digest?.totals.revisionChecksBlocked).toBe(2);
    expect(digest?.totals.revisionIntegrityIssues).toBe(3);
    expect(digest?.totals.grandTotal).toBe(1 + 2 + 3);
    expect(digest?.societies[0].indexationSnapshotChanged).toBe(true);

    const leaseQuery = prismaMock.lease.findMany.mock.calls[0][0];
    expect(leaseQuery?.where).toMatchObject({
      societyId: "society-1",
      status: "EN_COURS",
      lastRevisionCheckError: { not: null },
    });
    expect(prismaMock.auditLog.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { societyId: "society-1", entity: "DailyDigest", entityId: "user-1" } }),
    );
  });

  it("ne renvoie pas les motifs déjà signalés ; signale ceux qui ont changé", async () => {
    const previous = buildIndexationCheckSnapshot(CHECKED_LEASES);
    // lease-a : motif modifié depuis le dernier digest.
    prismaMock.auditLog.findFirst.mockResolvedValue({
      details: { event: "DIGEST_INDEXATION_SNAPSHOT", ...previous, blocked: { ...previous.blocked, "lease-a": "ancien" } },
    } as never);

    const digest = await buildDailyDigestForUser("user-1", NOW);
    expect(digest?.societies[0].revisionChecks).toMatchObject({ blocked: 1, integrityIssues: 0, blockedTotal: 2, integrityTotal: 3 });
    expect(digest?.totals.grandTotal).toBe(1 + 1);
  });

  it("motifs inchangés : rien à signaler, instantané non réécrit", async () => {
    prismaMock.auditLog.findFirst.mockResolvedValue({ details: buildIndexationCheckSnapshot(CHECKED_LEASES) } as never);
    prismaMock.rentRevision.count.mockResolvedValue(0);

    const digest = await buildDailyDigestForUser("user-1", NOW);
    expect(digest?.totals.grandTotal).toBe(0);
    expect(digest?.societies[0].indexationSnapshotChanged).toBe(false);

    await recordDigestIndexationSnapshots(digest!);
    expect(createAuditLog).not.toHaveBeenCalled();
  });

  it("le lundi, rappel hebdomadaire de tous les motifs persistants", async () => {
    prismaMock.auditLog.findFirst.mockResolvedValue({ details: buildIndexationCheckSnapshot(CHECKED_LEASES) } as never);
    const digest = await buildDailyDigestForUser("user-1", MONDAY);
    expect(digest?.societies[0].revisionChecks).toMatchObject({ blocked: 2, integrityIssues: 3, weeklyReminder: true });
  });

  it("mémorise l'instantané dans le journal d'audit quand il a changé", async () => {
    const digest = await buildDailyDigestForUser("user-1", NOW);
    await recordDigestIndexationSnapshots(digest!);
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        societyId: "society-1",
        userId: "user-1",
        entity: "DailyDigest",
        entityId: "user-1",
        details: expect.objectContaining({
          event: "DIGEST_INDEXATION_SNAPSHOT",
          blocked: expect.objectContaining({ "lease-a": expect.any(String), "lease-b": expect.any(String) }),
        }),
      }),
    );
  });

  it("l'email renvoie vers le suivi des révisions filtré", async () => {
    const digest = await buildDailyDigestForUser("user-1", NOW);
    await sendDailyDigestEmail({
      to: digest!.userEmail,
      recipientName: digest!.userName,
      societies: digest!.societies,
      totals: digest!.totals,
      date: NOW,
    });
    const html: string = mockEmailsSend.mock.calls[0][0].html;
    expect(html).toContain("/baux/revisions?filtre=bloquees");
    expect(html).toContain("2</strong> baux dont la révision est bloquée");
    expect(html).toContain("/baux/revisions?filtre=anomalies");
    expect(html).toContain("3</strong> baux avec anomalie d'indexation");
    expect(html).toContain("nouveau ou modifié");
  });
});

describe("digest quotidien — échecs d'envoi (A229)", () => {
  it("compte une preuve passée en « Échec » par un événement Resend des dernières 24 h, même envoyée avant", async () => {
    const { matchesWhere } = await import("@/test/fake-rows");
    const rows = [
      // email.failed / email.suppressed reçu hier soir pour un envoi d'il y a trois jours.
      { societyId: "society-1", status: "FAILED", sentAt: new Date(2026, 11, 5, 9, 0), lastEventAt: new Date(2026, 11, 7, 20, 0) },
      // Échec ancien, déjà signalé.
      { societyId: "society-1", status: "BOUNCED", sentAt: new Date(2026, 11, 1, 9, 0), lastEventAt: new Date(2026, 11, 1, 9, 5) },
      // Livré : pas un échec.
      { societyId: "society-1", status: "DELIVERED", sentAt: new Date(2026, 11, 7, 20, 0), lastEventAt: new Date(2026, 11, 7, 20, 1) },
    ];
    prismaMock.emailDeliveryProof.count.mockImplementation((async (args: { where: Record<string, unknown> }) =>
      rows.filter((row) => matchesWhere(row, args.where)).length) as never);

    const digest = await buildDailyDigestForUser("user-1", NOW);

    expect(digest?.societies[0].emailDeliveryIssues).toBe(1);
  });
});
