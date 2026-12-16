import { beforeEach, describe, expect, it, vi } from "vitest";
import { prismaMock } from "@/test/mocks/prisma";
import { installNotificationStore } from "@/test/mocks/notification-store";

const { sendBankConsentExpiryEmail, reportError } = vi.hoisted(() => ({
  sendBankConsentExpiryEmail: vi.fn(),
  reportError: vi.fn(),
}));
vi.mock("@/lib/email", () => ({ sendBankConsentExpiryEmail }));
vi.mock("@/lib/non-blocking-log", () => ({ reportError, logNonBlocking: vi.fn() }));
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

  it("tous les envois refusés : ni notification ni stade enregistré, nouvel essai au passage suivant", async () => {
    const store = installNotificationStore();
    sendBankConsentExpiryEmail.mockResolvedValue({ success: false, error: "Quota dépassé" });

    const body = await (await GET(request())).json();

    expect(body.results).toEqual([
      { connectionId: "conn-1", stage: "D15", recipients: 0, skipped: "all emails failed, will retry" },
    ]);
    expect(store).toHaveLength(0);
    expect(prismaMock.bankConnection.update).not.toHaveBeenCalled();
    expect(reportError).toHaveBeenCalledTimes(2);

    // Passage suivant, messagerie rétablie : les deux destinataires sont prévenus.
    sendBankConsentExpiryEmail.mockResolvedValue({ success: true });
    await GET(request());
    expect(store.map((n) => n.userId)).toEqual(["u-1", "u-2"]);
    expect(prismaMock.bankConnection.update).toHaveBeenCalledOnce();
  });

  it("échec partiel : compté à part, le membre non joint garde la notification, stade enregistré", async () => {
    const store = installNotificationStore();
    sendBankConsentExpiryEmail
      .mockResolvedValueOnce({ success: false, error: "Adresse refusée" })
      .mockResolvedValueOnce({ success: true });

    const body = await (await GET(request())).json();

    expect(body.results).toEqual([{ connectionId: "conn-1", stage: "D15", recipients: 1 }]);
    expect(store.map((n) => n.userId).sort()).toEqual(["u-1", "u-2"]);
    expect(prismaMock.bankConnection.update).toHaveBeenCalledOnce();
  });

  it("A250 — B n'a reçu ni courriel ni notification : stade non enregistré, seul B est repris au passage suivant", async () => {
    const store = installNotificationStore();
    // B : courriel refusé et notification impossible (base indisponible).
    sendBankConsentExpiryEmail.mockImplementation(async ({ to }: { to: string }) =>
      to === "deux@test.fr" ? { success: false, error: "Adresse refusée" } : { success: true });
    const create = prismaMock.notification.create.getMockImplementation();
    prismaMock.notification.create.mockImplementation((async (args: { data: { userId: string } }) => {
      if (args.data.userId === "u-2") throw new Error("base indisponible");
      return create?.(args as never);
    }) as never);

    const first = await (await GET(request())).json();
    expect(first.results).toEqual([
      { connectionId: "conn-1", stage: "D15", recipients: 1, skipped: "some recipients not reached, will retry" },
    ]);
    expect(store.map((n) => n.userId)).toEqual(["u-1"]);
    expect(prismaMock.bankConnection.update).not.toHaveBeenCalled();

    // Passage suivant : messagerie et base rétablies, seul B est repris.
    prismaMock.notification.create.mockImplementation(create as never);
    sendBankConsentExpiryEmail.mockClear();
    sendBankConsentExpiryEmail.mockResolvedValue({ success: true });
    await GET(request());

    expect(sendBankConsentExpiryEmail).toHaveBeenCalledOnce();
    expect(sendBankConsentExpiryEmail.mock.calls[0][0]).toMatchObject({ to: "deux@test.fr" });
    expect(store.map((n) => n.userId)).toEqual(["u-1", "u-2"]);
    expect(prismaMock.bankConnection.update).toHaveBeenCalledOnce();
  });

  it("A283 — J-15 : courriel accepté puis notification en échec ; le passage suivant ne reprend que la notification", async () => {
    const store = installNotificationStore();
    const create = prismaMock.notification.create.getMockImplementation();
    prismaMock.notification.create.mockImplementation((async (args: { data: { userId: string } }) => {
      if (args.data.userId === "u-1") throw new Error("base indisponible");
      return create?.(args as never);
    }) as never);

    const first = await GET(request());
    const firstBody = await first.json();
    expect(sendBankConsentExpiryEmail).toHaveBeenCalledTimes(2);
    expect(firstBody.results[0]).toMatchObject({ skipped: "some recipients not reached, will retry" });
    expect(first.status).toBe(500);
    expect(firstBody).toMatchObject({ success: false, outcome: "failure" });
    expect(prismaMock.bankConnection.update).not.toHaveBeenCalled();

    // Passage suivant : la preuve d'envoi acceptée du courriel de u-1 marque le canal courriel.
    prismaMock.notification.create.mockImplementation(create as never);
    prismaMock.emailDeliveryProof.findMany.mockResolvedValue([{ recipientEmail: "UN@test.fr" }] as never);
    sendBankConsentExpiryEmail.mockClear();

    const second = await GET(request());
    expect(sendBankConsentExpiryEmail).not.toHaveBeenCalled();
    expect(store.map((n) => n.userId).sort()).toEqual(["u-1", "u-2"]);
    expect(prismaMock.bankConnection.update).toHaveBeenCalledOnce();
    expect(second.status).toBe(200);
    expect(await second.json()).toMatchObject({ success: true, outcome: "success" });

    // Marqueur du canal courriel : preuves acceptées de cette connexion depuis le début du stade J-15.
    expect(prismaMock.emailDeliveryProof.findMany).toHaveBeenLastCalledWith({
      where: {
        societyId: "soc-1",
        entityType: "BankConnection",
        entityId: "conn-1",
        status: { in: ["SENT", "DELIVERED", "BOUNCED", "COMPLAINED", "DELIVERY_DELAYED"] },
        sentAt: { gte: new Date("2026-12-12T08:00:00.000Z") },
        recipientEmail: { in: ["un@test.fr"], mode: "insensitive" },
      },
      select: { recipientEmail: true },
    });
  });

  it("A283 — un courriel accepté au stade précédent ne dispense pas du courriel du nouveau stade", async () => {
    installNotificationStore();
    // La requête est bornée au début du stade : une preuve plus ancienne n'est pas renvoyée.
    prismaMock.emailDeliveryProof.findMany.mockResolvedValue([] as never);
    await GET(request());
    expect(sendBankConsentExpiryEmail).toHaveBeenCalledTimes(2);
  });
});
