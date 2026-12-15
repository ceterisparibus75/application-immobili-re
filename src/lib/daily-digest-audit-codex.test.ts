/**
 * Audit Codex du 16/12/2026 — récapitulatif quotidien (A190, A191), scénarios reproduits.
 *
 * A190 : un meublé terminé au 31/12/2025, reconduit jusqu'au 31/12/2026, n'était pas signalé à J-15.
 * A191 : un rejet revenu le 16 pour un envoi du 14 n'était pas signalé ; le lien ne montrait que
 * les rejets alors que le compteur incluait les échecs.
 */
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

import { buildDailyDigestForUser } from "./daily-digest";
import { sendDailyDigestEmail } from "./email";
import { buildEmailDeliveryProofWhere, normalizeEmailDeliveryProofFilters } from "./email-delivery-proof-filters";

// 16/12/2026, 8 h 30 à Paris : J-15 avant le 31/12/2026.
const NOW = new Date("2026-12-16T07:30:00.000Z");

const RENEWED_FURNISHED = {
  id: "lease-meuble",
  leaseType: "MEUBLE",
  status: "EN_COURS",
  startDate: new Date("2024-12-31T23:00:00.000Z"),
  endDate: new Date("2025-12-30T23:00:00.000Z"), // 31/12/2025 à Paris
  durationMonths: 12,
  exitDate: null,
};

type Proof = { status: string; sentAt: Date; bouncedAt: Date | null; lastEventAt: Date | null };

/** Évalue (en mémoire) le filtre `count` des preuves d'envoi sur un jeu de preuves. */
function matches(proof: Proof, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, condition]) => {
    if (key === "societyId") return true;
    if (key === "OR") return (condition as Record<string, unknown>[]).some((sub) => matches(proof, sub));
    if (key === "AND") return (condition as Record<string, unknown>[]).every((sub) => matches(proof, sub));
    const value = proof[key as keyof Proof];
    if (condition === null) return value === null;
    if (typeof condition === "string") return value === condition;
    const c = condition as { in?: string[]; gte?: Date; lt?: Date; not?: null };
    if (c.in) return c.in.includes(value as string);
    if ("not" in c && c.not === null && value === null) return false;
    if (c.gte && (!(value instanceof Date) || value < c.gte)) return false;
    if (c.lt && (!(value instanceof Date) || value >= c.lt)) return false;
    return true;
  });
}

beforeEach(() => {
  vi.clearAllMocks();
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
  prismaMock.rentRevision.count.mockResolvedValue(0);
  prismaMock.document.count.mockResolvedValue(0);
  prismaMock.emailDeliveryProof.count.mockResolvedValue(0);
  prismaMock.lease.count.mockResolvedValue(0);
  prismaMock.auditLog.findFirst.mockResolvedValue(null);
  prismaMock.lease.findMany.mockImplementation(((args: { where?: Record<string, unknown> }) =>
    Promise.resolve(args?.where && "lastRevisionCheckError" in args.where ? [] : [RENEWED_FURNISHED])) as never);
});

describe("A190 — échéance après reconduction tacite", () => {
  it("le meublé reconduit jusqu'au 31/12/2026 est signalé à J-15", async () => {
    const digest = await buildDailyDigestForUser("user-1", NOW);
    expect(digest?.societies[0].leasesEndingSoon).toBe(1);
    expect(digest?.totals.leasesEndingSoon).toBe(1);
  });

  it("un bail dont le terme reconduit est lointain n'est pas signalé", async () => {
    prismaMock.lease.findMany.mockImplementation(((args: { where?: Record<string, unknown> }) =>
      Promise.resolve(
        args?.where && "lastRevisionCheckError" in args.where
          ? []
          : [{ ...RENEWED_FURNISHED, leaseType: "HABITATION", durationMonths: 36 }],
      )) as never);
    const digest = await buildDailyDigestForUser("user-1", NOW);
    expect(digest?.societies[0].leasesEndingSoon).toBe(0);
  });
});

describe("A191 — échecs de livraison sélectionnés sur la date de l'échec", () => {
  it("un rejet revenu le 16 pour un envoi du 14 est compté ; un vieux rejet ne l'est pas", async () => {
    const proofs: Proof[] = [
      // Envoi du 14, rejet revenu le 16 à 6 h : à signaler.
      { status: "BOUNCED", sentAt: new Date("2026-12-14T09:00:00Z"), bouncedAt: new Date("2026-12-16T06:00:00Z"), lastEventAt: new Date("2026-12-16T06:00:00Z") },
      // Envoi du 9, rejet du 10 : déjà signalé, à ne pas recompter.
      { status: "BOUNCED", sentAt: new Date("2026-12-09T09:00:00Z"), bouncedAt: new Date("2026-12-10T06:00:00Z"), lastEventAt: new Date("2026-12-10T06:00:00Z") },
      // Échec immédiat d'hier soir : à signaler.
      { status: "FAILED", sentAt: new Date("2026-12-15T20:00:00Z"), bouncedAt: null, lastEventAt: null },
      // Livré : jamais compté.
      { status: "DELIVERED", sentAt: new Date("2026-12-16T06:00:00Z"), bouncedAt: null, lastEventAt: null },
    ];
    prismaMock.emailDeliveryProof.count.mockImplementation(((args: { where: Record<string, unknown> }) =>
      Promise.resolve(proofs.filter((proof) => matches(proof, args.where)).length)) as never);

    const digest = await buildDailyDigestForUser("user-1", NOW);
    expect(digest?.societies[0].emailDeliveryIssues).toBe(2);
  });

  it("le lien du courriel couvre les mêmes statuts que le compteur", async () => {
    const digest = await buildDailyDigestForUser("user-1", NOW);
    await sendDailyDigestEmail({
      to: "gestion@example.com",
      recipientName: "Alice",
      societies: digest!.societies,
      totals: { ...digest!.totals, emailDeliveryIssues: 2, grandTotal: 3 },
      date: NOW,
    });
    const html: string = mockEmailsSend.mock.calls[0][0].html;
    expect(html).toContain("/documents/preuves-envoi?status=BOUNCED,FAILED");
  });

  it("la page des preuves accepte plusieurs statuts", () => {
    const filters = normalizeEmailDeliveryProofFilters({ status: "BOUNCED,FAILED" });
    expect(buildEmailDeliveryProofWhere("society-1", filters)).toMatchObject({
      societyId: "society-1",
      status: { in: ["BOUNCED", "FAILED"] },
    });
  });
});
