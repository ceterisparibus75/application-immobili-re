/**
 * Audit Codex du 16/12/2026, A192 : deux exécutions le même jour envoyaient deux récapitulatifs.
 * L'envoi est désormais réservé (updateMany conditionnelle sur le jour civil de Paris) avant le
 * courriel ; un envoi en échec rend la réservation.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";

const { buildDailyDigestForUser, getEligibleUserIdsForDigest, recordDigestIndexationSnapshots, sendDailyDigestEmail } =
  vi.hoisted(() => ({
    buildDailyDigestForUser: vi.fn(),
    getEligibleUserIdsForDigest: vi.fn(),
    recordDigestIndexationSnapshots: vi.fn(),
    sendDailyDigestEmail: vi.fn(),
  }));

vi.mock("@/lib/daily-digest", () => ({ buildDailyDigestForUser, getEligibleUserIdsForDigest, recordDigestIndexationSnapshots }));
vi.mock("@/lib/email", () => ({ sendDailyDigestEmail }));
vi.mock("@/lib/non-blocking-log", () => ({ reportError: vi.fn(), logNonBlocking: vi.fn() }));
vi.mock("@/lib/env", () => ({ env: process.env }));

import { GET } from "./route";

const PREVIOUS = new Date("2026-12-15T07:30:00.000Z");
const digest = {
  userId: "user-1",
  userEmail: "gestion@example.com",
  userName: "Alice Martin",
  societies: [],
  totals: { grandTotal: 3 },
  previousSentAt: PREVIOUS,
};

function request() {
  return new Request("http://localhost/api/cron/daily-digest", { headers: { Authorization: "Bearer cron-secret" } }) as never;
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.CRON_SECRET = "cron-secret";
  getEligibleUserIdsForDigest.mockResolvedValue(["user-1"]);
  buildDailyDigestForUser.mockResolvedValue(digest);
  recordDigestIndexationSnapshots.mockResolvedValue(undefined);
  sendDailyDigestEmail.mockResolvedValue({ success: true, emailId: "email-1" });
  prismaMock.user.updateMany.mockResolvedValue({ count: 1 } as never);
  prismaMock.user.findUnique.mockResolvedValue({ dailyDigestLastSentAt: PREVIOUS } as never);
  prismaMock.user.update.mockResolvedValue({} as never);
});

describe("GET /api/cron/daily-digest — un seul récapitulatif par jour (A192)", () => {
  it("réserve l'envoi pour le jour civil de Paris AVANT le courriel", async () => {
    const response = await GET(request());
    const body = await response.json();

    expect(body).toMatchObject({ success: true, sent: 1 });
    expect(prismaMock.user.updateMany).toHaveBeenCalledTimes(1);
    const reservation = prismaMock.user.updateMany.mock.calls[0][0];
    expect(reservation.where).toMatchObject({ id: "user-1" });
    expect(JSON.stringify(reservation.where)).toContain("dailyDigestLastSentAt");
    expect(prismaMock.user.updateMany.mock.invocationCallOrder[0]).toBeLessThan(sendDailyDigestEmail.mock.invocationCallOrder[0]);
  });

  it("seconde exécution du même jour : réservation refusée, aucun courriel", async () => {
    prismaMock.user.updateMany.mockResolvedValue({ count: 0 } as never);

    const response = await GET(request());
    const body = await response.json();

    expect(sendDailyDigestEmail).not.toHaveBeenCalled();
    expect(body).toMatchObject({ success: true, sent: 0 });
  });

  it("envoi refusé : l'ancienne date est remise pour permettre une reprise", async () => {
    sendDailyDigestEmail.mockResolvedValue({ success: false, error: "refusé" });

    const response = await GET(request());
    const body = await response.json();

    expect(body).toMatchObject({ sent: 0, errors: 1 });
    expect(prismaMock.user.updateMany).toHaveBeenCalledTimes(2);
    const restore = prismaMock.user.updateMany.mock.calls[1][0];
    expect(restore.data).toEqual({ dailyDigestLastSentAt: PREVIOUS });
    expect(recordDigestIndexationSnapshots).not.toHaveBeenCalled();
  });
});
