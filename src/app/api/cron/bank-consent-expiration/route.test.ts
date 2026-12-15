import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import { installNotificationStore } from "@/test/mocks/notification-store";

const { sendBankConsentExpiryEmail } = vi.hoisted(() => ({ sendBankConsentExpiryEmail: vi.fn() }));
vi.mock("@/lib/email", () => ({ sendBankConsentExpiryEmail }));
vi.mock("@/lib/env", () => ({ env: process.env }));

import { GET } from "./route";

const NOW = new Date("2026-12-17T08:00:00.000Z");
const connection = {
  id: "conn-1",
  societyId: "soc-1",
  provider: "POWENS",
  institutionName: "Banque Test",
  expiresAt: new Date("2026-12-27T08:00:00.000Z"), // J-10 → stade D15
  lastExpiryNoticeStage: null,
  society: { name: "SCI Test" },
  bankAccounts: [{ accountName: "Compte courant" }],
};
const memberships = [
  { userId: "u-1", user: { email: "un@test.fr", firstName: "Un", name: null } },
  { userId: "u-2", user: { email: "deux@test.fr", firstName: "Deux", name: null } },
];
const request = () =>
  new Request("http://localhost/api/cron/bank-consent-expiration", {
    headers: { Authorization: "Bearer cron-secret" },
  }) as never;

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  process.env.CRON_SECRET = "cron-secret";
  prismaMock.bankConnection.findMany.mockResolvedValue([connection] as never);
  prismaMock.userSociety.findMany.mockResolvedValue(memberships as never);
  prismaMock.bankConnection.update.mockResolvedValue({} as never);
  sendBankConsentExpiryEmail.mockResolvedValue({ success: true });
});

describe("GET /api/cron/bank-consent-expiration", () => {
  it("prévient chaque destinataire et mémorise le stade", async () => {
    const store = installNotificationStore();
    const body = await (await GET(request())).json();

    expect(body.results).toEqual([{ connectionId: "conn-1", stage: "D15", recipients: 2 }]);
    expect(sendBankConsentExpiryEmail).toHaveBeenCalledTimes(2);
    expect(store.map((n) => [n.userId, n.link])).toEqual([
      ["u-1", "/banque?connexion=conn-1&stade=D15"],
      ["u-2", "/banque?connexion=conn-1&stade=D15"],
    ]);
    expect(prismaMock.bankConnection.update).toHaveBeenCalledWith({
      where: { id: "conn-1" },
      data: { lastExpiryNoticeAt: NOW, lastExpiryNoticeStage: "D15" },
    });
  });

  it("A174 — reprise après interruption : seul le destinataire manquant est prévenu, sans doublon", async () => {
    // Passage interrompu après u-1 : stade non mémorisé, u-1 déjà notifié.
    const store = installNotificationStore([
      {
        userId: "u-1", societyId: "soc-1", type: "BANK_CONSENT_EXPIRING", title: "t", message: "m",
        link: "/banque?connexion=conn-1&stade=D15", createdAt: new Date("2026-12-17T07:59:00.000Z"),
      },
    ]);

    await GET(request());

    expect(sendBankConsentExpiryEmail).toHaveBeenCalledOnce();
    expect(sendBankConsentExpiryEmail.mock.calls[0][0]).toMatchObject({ to: "deux@test.fr" });
    expect(store.map((n) => n.userId)).toEqual(["u-1", "u-2"]);
  });
});
